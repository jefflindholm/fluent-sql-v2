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
        'where "users"."id" = $1',
      params: [10],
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
      params: [],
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
        '(select "users"."id" from "users" where "users"."id" > $1) as "recent" ' +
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
    expect(a.toSql().params).toEqual([1]);
    expect(b.toSql().params).toEqual([2]);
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
        '"users"."name" like $1 ' +
        'and not ("users"."id" is null) ' +
        'and ("users"."id" = $2 or "users"."id" = $3)',
      params: ["%jeff%", 1, 2],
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
        '("users"."id" > $1 and "users"."id" < $2 and "users"."id" in ($3, $4, $5)) ' +
        'and "users"."id" between $6 and $7',
      params: [1, 5, 2, 3, 4, 1, 10],
    });
  });

  it("supports subqueries in IN and EXISTS", () => {
    const admins = userTypes.select(userTypes.id).where(userTypes.name.eq("admin"));

    const query = users.select(users.id).where(users.typeId.in(admins)).where(exists(admins));

    expect(query.toSql()).toEqual({
      sql:
        'select "users"."id" from "users" where ' +
        '"users"."type_id" in (select "user_types"."id" from "user_types" ' +
        'where "user_types"."name" = $1) ' +
        'and exists (select "user_types"."id" from "user_types" ' +
        'where "user_types"."name" = $2)',
      params: ["admin", "admin"],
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
        'group by "users"."type_id" having count("users"."id") > $1 ' +
        'order by "users"."type_id" desc limit 10 offset 5',
      params: [2],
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
        'lower("users"."name") = $1 and upper(name) = $2',
      params: ["jeff", "JEFF"],
    });
  });

  it("returns dialect-tagged parameters", () => {
    const query = users.select(users.id).where(users.id.eq(1));
    const result = query.toSql();

    expect(result.params).toEqual([1]);
    expect(result.sql).toContain("$1");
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
});
