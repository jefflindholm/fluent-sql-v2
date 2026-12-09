import { describe, expect, it } from "vitest";
import { mssql, mysql, postgres, sqlServer, sqlite, sqlite3, sqlserver } from "./dialect";
import { col, table } from "./table";

const users = table("users", {
  id: col<number>(),
  name: col<string>(),
});

const userTypes = table("user_types", {
  id: col<number>(),
});

describe("sqlite dialect", () => {
  it("renders named placeholders with quoted identifiers", () => {
    const query = users.select(users.id).where(users.id.eq(1));

    expect(query.toSql(sqlite)).toEqual({
      sql: 'select "users"."id" from "users" where "users"."id" = :users_id',
      params: { users_id: 1 },
    });
  });

  it("renders counts with the sqlite dialect", () => {
    const query = users.select(users.id).where(users.id.gt(0));

    expect(query.toCountSql(sqlite)).toEqual({
      sql: 'select count(*) from "users" where "users"."id" > :users_id',
      params: { users_id: 0 },
    });
  });

  it("translates ILIKE to LIKE", () => {
    const query = users.select(users.id).where(users.name.ilike("%jeff%"));

    expect(query.toSql(sqlite).sql).toBe(
      'select "users"."id" from "users" where "users"."name" like :users_name',
    );
    expect(query.toSql(postgres).sql).toBe(
      'select "users"."id" from "users" where "users"."name" ilike :users_name',
    );
  });

  it("rejects DISTINCT ON", () => {
    const query = users.select(users.id).distinctOn(users.id);

    expect(() => query.toSql(sqlite)).toThrow(
      /distinctOn\(\) is not supported by the sqlite dialect/,
    );
    expect(query.toSql(postgres).sql).toContain('distinct on ("users"."id")');
  });

  it("exposes a sqlite3 alias", () => {
    expect(sqlite3).toBe(sqlite);
  });
});

describe("mysql dialect", () => {
  it("renders backtick-quoted identifiers and named placeholders", () => {
    const query = users.select(users.id).where(users.id.eq(1));

    expect(query.toSql(mysql)).toEqual({
      sql: "select `users`.`id` from `users` where `users`.`id` = :users_id",
      params: { users_id: 1 },
    });
  });

  it("translates ILIKE to LIKE", () => {
    const query = users.select(users.id).where(users.name.ilike("%jeff%"));

    expect(query.toSql(mysql).sql).toBe(
      "select `users`.`id` from `users` where `users`.`name` like :users_name",
    );
  });

  it("uses LIMIT/OFFSET pagination", () => {
    const query = users.select(users.id).orderBy(users.id).limit(10).offset(5);

    expect(query.toSql(mysql).sql).toBe(
      "select `users`.`id` from `users` order by `users`.`id` asc limit 10 offset 5",
    );
  });

  it("rejects DISTINCT ON, NULLS ordering, and FULL JOIN", () => {
    expect(() => users.select(users.id).distinctOn(users.id).toSql(mysql)).toThrow(
      /distinctOn\(\) is not supported by the mysql dialect/,
    );
    expect(() => users.select(users.id).orderBy(users.name, "asc", "last").toSql(mysql)).toThrow(
      /nulls last is not supported by the mysql dialect/,
    );
    expect(() =>
      users.select(users.id).fullJoin(userTypes).on(userTypes.id, users.id).toSql(mysql),
    ).toThrow(/full join is not supported by the mysql dialect/);
  });
});

describe("mssql dialect", () => {
  it("renders bracket-quoted identifiers and @ placeholders", () => {
    const query = users.select(users.id).where(users.id.eq(1));

    expect(query.toSql(mssql)).toEqual({
      sql: "select [users].[id] from [users] where [users].[id] = @users_id",
      params: { users_id: 1 },
    });
  });

  it("translates ILIKE to LIKE", () => {
    const query = users.select(users.id).where(users.name.ilike("%jeff%"));

    expect(query.toSql(mssql).sql).toBe(
      "select [users].[id] from [users] where [users].[name] like @users_name",
    );
  });

  it("renders LIMIT with OFFSET/FETCH pagination", () => {
    const query = users.select(users.id).limit(10);

    expect(query.toSql(mssql).sql).toBe(
      "select [users].[id] from [users] order by (select null) offset 0 rows fetch next 10 rows only",
    );
  });

  it("renders OFFSET/FETCH with an existing order", () => {
    const query = users.select(users.id).orderBy(users.id).limit(10).offset(5);

    expect(query.toSql(mssql).sql).toBe(
      "select [users].[id] from [users] order by [users].[id] asc offset 5 rows fetch next 10 rows only",
    );
  });

  it("renders OFFSET-only pagination", () => {
    const query = users.select(users.id).offset(5);

    expect(query.toSql(mssql).sql).toBe(
      "select [users].[id] from [users] order by (select null) offset 5 rows",
    );
  });

  it("rejects DISTINCT ON and NULLS ordering", () => {
    expect(() => users.select(users.id).distinctOn(users.id).toSql(mssql)).toThrow(
      /distinctOn\(\) is not supported by the mssql dialect/,
    );
    expect(() => users.select(users.id).orderBy(users.name, "asc", "last").toSql(mssql)).toThrow(
      /nulls last is not supported by the mssql dialect/,
    );
  });

  it("exposes sqlserver aliases", () => {
    expect(sqlserver).toBe(mssql);
    expect(sqlServer).toBe(mssql);
  });
});
