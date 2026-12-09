import { describe, expect, expectTypeOf, it } from "vitest";
import { and, exists, not, or } from "./conditions";
import { SqlBuildError } from "./errors";
import { avg, cast, coalesce, count, countDistinct, max, min, sum } from "./functions";
import type { SqlQuery } from "./query";
import { raw, sql } from "./raw";
import { col, table } from "./table";

type RowOfQuery<Q> = Q extends SqlQuery<infer R> ? R : never;

const users = table("users", {
  id: col<number>(),
  name: col<string>(),
  typeId: col<number>(),
});

const userTypes = table("user_types", {
  id: col<number>(),
  name: col<string>(),
});

const addresses = table("addresses", {
  userId: col<number>(),
  line1: col<string>(),
});

describe("SqlQuery", () => {
  it("builds the original spec example", () => {
    const query = users
      .select(users.star)
      .where(users.id.eq(10))
      .leftJoin(userTypes)
      .on(userTypes.id, users.typeId);

    expect(query.toSql()).toEqual({
      sql:
        'select "users".* from "users" ' +
        'left join "user_types" on "user_types"."id" = "users"."type_id" ' +
        'where "users"."id" = :users_id',
      params: { users_id: 10 },
    });
  });

  it("supports aliased tables in self-joins", () => {
    const employees = table("employees", {
      id: col<number>(),
      managerId: col<number>(),
      name: col<string>(),
    });
    const manager = employees.as("manager");

    const query = employees
      .select(employees.name, manager.name.as("manager_name"))
      .leftJoin(manager)
      .on(manager.id, employees.managerId);

    expect(query.toSql()).toEqual({
      sql:
        'select "employees"."name", "manager"."name" as "manager_name" ' +
        'from "employees" left join "employees" as "manager" ' +
        'on "manager"."id" = "employees"."manager_id"',
      params: {},
    });
  });

  it("aliases aggregate expressions", () => {
    const query = users.select(count(users.id).as("total"));

    expect(query.toSql().sql).toBe('select count("users"."id") as "total" from "users"');
    expectTypeOf<RowOfQuery<typeof query>>().toExtend<{ total: number }>();
  });

  it("aliases subqueries as table sources", () => {
    const recent = users.select(users.id).where(users.id.gt(0)).as("recent");

    const query = users.select(users.id).innerJoin(recent).on(users.id, users.id);

    expect(query.toSql().sql).toBe(
      'select "users"."id" from "users" inner join ' +
        '(select "users"."id" from "users" where "users"."id" > :users_id) as "recent" ' +
        'on "users"."id" = "users"."id"',
    );
  });

  it("supports multiple select() calls", () => {
    const query = users.select(users.id).select(users.name);

    expect(query.toSql().sql).toBe('select "users"."id", "users"."name" from "users"');
    expectTypeOf<RowOfQuery<typeof query>>().toExtend<{
      id: number;
      name: string;
    }>();
  });

  it("is immutable", () => {
    const base = users.select(users.id);
    const a = base.where(users.id.eq(1));
    const b = base.where(users.id.eq(2));

    expect(base.toSql().sql).toBe('select "users"."id" from "users"');
    expect(a.toSql().params).toEqual({ users_id: 1 });
    expect(b.toSql().params).toEqual({ users_id: 2 });
  });

  it("accumulates where conditions with AND and groups boolean expressions", () => {
    const query = users
      .select(users.id)
      .where(users.name.like("%jeff%"))
      .where(not(users.id.isNull()))
      .where(or(users.id.eq(1), users.id.eq(2)));

    expect(query.toSql()).toEqual({
      sql:
        'select "users"."id" from "users" where ' +
        '"users"."name" like :users_name ' +
        'and not ("users"."id" is null) ' +
        'and ("users"."id" = :users_id or "users"."id" = :users_id_2)',
      params: { users_name: "%jeff%", users_id: 1, users_id_2: 2 },
    });
  });

  it("renders and(), in() and between()", () => {
    const query = users
      .select(users.id)
      .where(and(users.id.gt(1), users.id.lt(5), users.id.in([2, 3, 4])))
      .where(users.id.between(1, 10));

    expect(query.toSql()).toEqual({
      sql:
        'select "users"."id" from "users" where ' +
        '("users"."id" > :users_id and "users"."id" < :users_id_2 ' +
        'and "users"."id" in (:users_id_3, :users_id_4, :users_id_5)) ' +
        'and "users"."id" between :users_id_6 and :users_id_7',
      params: {
        users_id: 1,
        users_id_2: 5,
        users_id_3: 2,
        users_id_4: 3,
        users_id_5: 4,
        users_id_6: 1,
        users_id_7: 10,
      },
    });
  });

  it("supports subqueries in IN and EXISTS", () => {
    const admins = userTypes.select(userTypes.id).where(userTypes.name.eq("admin"));

    const query = users.select(users.id).where(users.typeId.in(admins)).where(exists(admins));

    expect(query.toSql()).toEqual({
      sql:
        'select "users"."id" from "users" where ' +
        '"users"."type_id" in (select "user_types"."id" from "user_types" ' +
        'where "user_types"."name" = :user_types_name) ' +
        'and exists (select "user_types"."id" from "user_types" ' +
        'where "user_types"."name" = :user_types_name_2)',
      params: { user_types_name: "admin", user_types_name_2: "admin" },
    });
  });

  it("supports grouping, aggregates, having, ordering and pagination", () => {
    const query = users
      .select(users.typeId, count(users.id))
      .groupBy(users.typeId)
      .having(count(users.id).gt(2))
      .orderBy(users.typeId, "desc")
      .limit(10)
      .offset(5);

    expect(query.toSql()).toEqual({
      sql:
        'select "users"."type_id", count("users"."id") from "users" ' +
        'group by "users"."type_id" having count("users"."id") > :p1 ' +
        'order by "users"."type_id" desc limit 10 offset 5',
      params: { p1: 2 },
    });
  });

  it("supports distinct and USING joins", () => {
    const query = users.select(users.id).distinct().leftJoin(userTypes).using("id");

    expect(query.toSql().sql).toBe(
      'select distinct "users"."id" from "users" left join "user_types" using ("id")',
    );
  });

  it("renders aggregate and scalar functions", () => {
    const query = users.select(
      min(users.id),
      max(users.id),
      sum(users.id),
      avg(users.id),
      count(),
      countDistinct(users.name),
      coalesce(users.name, raw("'unknown'")),
      cast<string>(users.id, "text"),
    );

    expect(query.toSql().sql).toBe(
      'select min("users"."id"), max("users"."id"), sum("users"."id"), avg("users"."id"), ' +
        'count(*), count(distinct "users"."name"), ' +
        'coalesce("users"."name", \'unknown\'), cast("users"."id" as text) from "users"',
    );
  });

  it("supports raw() and the sql template", () => {
    const query = users
      .select(users.id)
      .where(sql`lower(${users.name}) = ${"jeff"}`)
      .where(raw("upper(name) = ?", "JEFF"));

    expect(query.toSql()).toEqual({
      sql:
        'select "users"."id" from "users" where ' +
        'lower("users"."name") = :p1 and upper(name) = :p2',
      params: { p1: "jeff", p2: "JEFF" },
    });
  });

  it("returns named parameters", () => {
    const query = users.select(users.id).where(users.id.eq(1));
    const result = query.toSql();

    expect(result.params).toEqual({ users_id: 1 });
    expect(result.sql).toContain(":users_id");
  });

  it("renders a count(*) query with the same joins and filters", () => {
    const query = users
      .select(users.star)
      .leftJoin(userTypes)
      .on(userTypes.id, users.typeId)
      .where(users.id.eq(10))
      .orderBy(users.name);

    expect(query.toCountSql()).toEqual({
      sql:
        'select count(*) from "users" ' +
        'left join "user_types" on "user_types"."id" = "users"."type_id" ' +
        'where "users"."id" = :users_id',
      params: { users_id: 10 },
    });
  });

  it("counts paginated results through a subquery", () => {
    const query = users
      .select(users.id)
      .where(users.typeId.eq(2))
      .orderBy(users.id, "desc")
      .limit(10)
      .offset(5);

    expect(query.toCountSql()).toEqual({
      sql:
        "select count(*) from (" +
        'select "users"."id" from "users" where "users"."type_id" = :users_type_id ' +
        'order by "users"."id" desc limit 10 offset 5) as "count"',
      params: { users_type_id: 2 },
    });
  });

  it("counts grouped and distinct results through a subquery", () => {
    const grouped = users
      .select(users.typeId, count(users.id))
      .groupBy(users.typeId)
      .having(count(users.id).gt(2));

    expect(grouped.toCountSql()).toEqual({
      sql:
        "select count(*) from (" +
        'select "users"."type_id", count("users"."id") from "users" ' +
        'group by "users"."type_id" having count("users"."id") > :p1) as "count"',
      params: { p1: 2 },
    });

    const distinct = users.select(users.typeId).distinct();

    expect(distinct.toCountSql()).toEqual({
      sql: "select count(*) from " + '(select distinct "users"."type_id" from "users") as "count"',
      params: {},
    });
  });

  it("supports cross joins without on()/using()", () => {
    const query = users.select(users.id).crossJoin(userTypes).where(users.id.eq(1));

    expect(query.toSql()).toEqual({
      sql: 'select "users"."id" from "users" cross join "user_types" where "users"."id" = :users_id',
      params: { users_id: 1 },
    });
  });

  it("allows another join after a completed cross join", () => {
    const query = users
      .select(users.id)
      .crossJoin(userTypes)
      .leftJoin(addresses)
      .on(addresses.userId, users.id)
      .where(users.typeId.eq(1));

    expect(query.toSql()).toEqual({
      sql:
        'select "users"."id" from "users" cross join "user_types" ' +
        'left join "addresses" on "addresses"."user_id" = "users"."id" ' +
        'where "users"."type_id" = :users_type_id',
      params: { users_type_id: 1 },
    });
  });

  it("renders a subquery on the right-hand side of a comparison", () => {
    const adminType = userTypes.select(userTypes.id).where(userTypes.name.eq("admin"));
    const query = users.select(users.id).where(users.typeId.eq(adminType));

    expect(query.toSql()).toEqual({
      sql:
        'select "users"."id" from "users" where "users"."type_id" = ' +
        '(select "user_types"."id" from "user_types" where "user_types"."name" = :user_types_name)',
      params: { user_types_name: "admin" },
    });
  });

  it("renders subqueries in other comparison operators and BETWEEN bounds", () => {
    const adminType = userTypes.select(userTypes.id).where(userTypes.name.eq("admin"));
    const query = users
      .select(users.id)
      .where(users.typeId.gt(adminType))
      .where(users.typeId.between(adminType, adminType));

    expect(query.toSql()).toEqual({
      sql:
        'select "users"."id" from "users" where ' +
        '"users"."type_id" > ' +
        '(select "user_types"."id" from "user_types" where "user_types"."name" = :user_types_name) ' +
        'and "users"."type_id" between ' +
        '(select "user_types"."id" from "user_types" ' +
        'where "user_types"."name" = :user_types_name_2) and ' +
        '(select "user_types"."id" from "user_types" ' +
        'where "user_types"."name" = :user_types_name_3)',
      params: {
        user_types_name: "admin",
        user_types_name_2: "admin",
        user_types_name_3: "admin",
      },
    });
  });

  it("renders expressions in BETWEEN bounds", () => {
    const query = users.select(users.id).where(users.id.between(users.typeId, users.typeId));

    expect(query.toSql()).toEqual({
      sql:
        'select "users"."id" from "users" where ' +
        '"users"."id" between "users"."type_id" and "users"."type_id"',
      params: {},
    });
  });

  it("strips aliases in GROUP BY and ORDER BY", () => {
    const query = users
      .select(users.typeId.as("t"), users.name.as("n"))
      .groupBy(users.typeId.as("t"), users.name.as("n"))
      .orderBy(users.typeId.as("t"), "desc")
      .orderBy(users.name.as("n"), "asc", "last");

    expect(query.toSql()).toEqual({
      sql:
        'select "users"."type_id" as "t", "users"."name" as "n" from "users" ' +
        'group by "users"."type_id", "users"."name" ' +
        'order by "users"."type_id" desc, "users"."name" asc nulls last',
      params: {},
    });
  });
});

describe("removeColumn()", () => {
  it("removes an explicitly selected column", () => {
    const query = users.select(users.id, users.name, users.typeId).removeColumn(users.name);

    expect(query.toSql()).toEqual({
      sql: 'select "users"."id", "users"."type_id" from "users"',
      params: {},
    });
    expectTypeOf<RowOfQuery<typeof query>>().toExtend<{ id: number; type_id: number }>();
  });

  it("expands a star and removes the column", () => {
    const query = users.select(users.star).removeColumn(users.name);

    expect(query.toSql()).toEqual({
      sql: 'select "users"."id", "users"."type_id" from "users"',
      params: {},
    });
  });

  it("expands star columns in id-first alphabetical order", () => {
    const user = table("user", {
      userId: col<number>(),
      name: col<string>(),
      addressId: col<number>(),
      userTypeId: col<number>(),
    });

    const query = user.select(user.star).removeColumn(user.name);

    expect(query.toSql().sql).toBe(
      'select "user"."user_id", "user"."address_id", "user"."user_type_id" from "user"',
    );
  });

  it("expands only the matching star across multiple tables", () => {
    const query = users.select(users.star, userTypes.star).removeColumn(userTypes.id);

    expect(query.toSql().sql).toBe('select "users".*, "user_types"."name" from "users"');
  });

  it("preserves filters after removing a column", () => {
    const query = users.select(users.star).where(users.id.eq(1)).removeColumn(users.name);

    expect(query.toSql()).toEqual({
      sql: 'select "users"."id", "users"."type_id" from "users" where "users"."id" = :users_id',
      params: { users_id: 1 },
    });
  });

  it("throws when the column is not selected", () => {
    const query = users.select(users.id);

    expect(() => query.removeColumn(users.name)).toThrow(SqlBuildError);
    expect(() => query.removeColumn(users.name)).toThrow(
      'column "name" is not in the selected column list',
    );
  });

  it("throws when the column is not part of the selected star", () => {
    const query = users.select(users.star);

    expect(() => query.removeColumn(userTypes.id)).toThrow(
      'column "id" is not in the selected column list',
    );
  });

  it("rejects removing the last selected column", () => {
    const query = users.select(users.id);

    expect(() => query.removeColumn(users.id)).toThrow(/no selected columns/);
  });
});

describe("build-time validation", () => {
  it("requires on()/using() after a join", () => {
    const pending = users.select(users.id).leftJoin(userTypes);

    expect(() => pending.where(users.id.eq(1))).toThrow(SqlBuildError);
    expect(() => pending.toSql()).toThrow(/join requires/);
  });

  it("rejects a second join condition", () => {
    const joined = users.select(users.id).leftJoin(userTypes).on(userTypes.id, users.typeId);

    expect(() => joined.on(userTypes.id, users.typeId)).toThrow(/already has/);
  });

  it("rejects empty IN lists", () => {
    expect(() => users.id.in([])).toThrow(/at least one value/);
  });

  it("rejects empty and()/or() groups", () => {
    expect(() => and()).toThrow(/at least one condition/);
    expect(() => or()).toThrow(/at least one condition/);
  });

  it("rejects negative limit/offset", () => {
    expect(() => users.select(users.id).limit(-1)).toThrow(/non-negative/);
    expect(() => users.select(users.id).offset(1.5)).toThrow(/non-negative/);
  });

  it("rejects on()/using() on a cross join", () => {
    const joined = users.select(users.id).crossJoin(userTypes);

    expect(() => joined.on(userTypes.id, users.typeId)).toThrow(/cross join/);
    expect(() => joined.using("id")).toThrow(/cross join/);
  });

  it("rejects an empty using() column list", () => {
    const joined = users.select(users.id).leftJoin(userTypes);

    expect(() => joined.using()).toThrow(/at least one column/);
  });

  it("validates raw() placeholder counts", () => {
    expect(() => raw("? = ?", 1)).toThrow(SqlBuildError);
    expect(() => raw("? = ?", 1, 2, 3)).toThrow(SqlBuildError);
    expect(() => raw("? = ?", 1)).toThrow(/received 1 value\(s\) for 2 placeholder\(s\)/);
    expect(() => raw("? = ?", 1, 2, 3)).toThrow(/received 3 value\(s\) for 2 placeholder\(s\)/);
  });

  it("accepts raw() text with matching placeholder counts", () => {
    expect(() => raw("now()")).not.toThrow();
    expect(() => raw("? = ?", 1, 2)).not.toThrow();
  });
});
