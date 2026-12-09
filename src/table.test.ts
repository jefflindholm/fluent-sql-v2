import { describe, expect, expectTypeOf, it } from "vitest";
import { SqlBuildError } from "./errors";
import type { SqlQuery } from "./query";
import type { SqlCol } from "./table";
import { col, table } from "./table";

type RowOfQuery<Q> = Q extends SqlQuery<infer R> ? R : never;

const users = table("users", {
  id: col<number>(),
  name: col<string>(),
  typeId: col<number>(),
});

describe("table()", () => {
  it("derives snake_case column names from property keys", () => {
    expect(users.typeId.name).toBe("type_id");
    expect(users.name.name).toBe("name");
  });

  it("accepts an explicit column name", () => {
    const legacy = table("legacy", { legacyId: col<number>("weird_id") });
    expect(legacy.legacyId.name).toBe("weird_id");
  });

  it("expands the star selector into ordered columns", () => {
    const query = users.select(users.star).where(users.id.eq(10));

    expect(query.toSql()).toEqual({
      sql:
        'select "users"."id", "users"."name", "users"."type_id" from "users" ' +
        'where "users"."id" = :users_id',
      params: { users_id: 10 },
    });
  });

  it("renders table aliases", () => {
    const u = users.as("u");
    const query = u.select(u.star).where(u.id.eq(1));

    expect(query.toSql()).toEqual({
      sql:
        'select "u"."id", "u"."name", "u"."type_id" from "users" as "u" ' +
        'where "u"."id" = :u_id',
      params: { u_id: 1 },
    });
  });

  it("renders column aliases", () => {
    const query = users.select(users.name.as("userName"), users.typeId.as("type"));

    expect(query.toSql().sql).toBe(
      'select "users"."name" as "userName", "users"."type_id" as "type" from "users"',
    );
  });

  it("orders columns with table id columns first, then alphabetically", () => {
    const user = table("user", {
      userId: col<number>(),
      name: col<string>(),
      addressId: col<number>(),
      userTypeId: col<number>(),
    });

    const expected = ["user_id", "address_id", "name", "user_type_id"];

    expect(user.columns().map((column) => column.name)).toEqual(expected);
    expect(user.star.columns().map((column) => column.name)).toEqual(expected);
    expect(
      user
        .as("u")
        .columns()
        .map((column) => column.name),
    ).toEqual(expected);
  });

  it("recognizes bare and compact table id columns", () => {
    const widget = table("widget", {
      name: col<string>(),
      widgetid: col<number>(),
      code: col<string>(),
    });

    expect(widget.columns().map((column) => column.name)).toEqual(["widgetid", "code", "name"]);

    const gadget = table("gadget", {
      name: col<string>(),
      code: col<string>(),
      id: col<number>(),
    });

    expect(gadget.columns().map((column) => column.name)).toEqual(["id", "code", "name"]);
  });

  it("preserves column types on aliased tables", () => {
    const u = users.as("u");

    expectTypeOf(u.id).toEqualTypeOf<SqlCol<number, "id", "users">>();
    expectTypeOf(u.typeId).toEqualTypeOf<SqlCol<number, "type_id", "users">>();
  });

  it("rejects empty aliases", () => {
    expect(() => users.name.as("")).toThrow(SqlBuildError);
    expect(() => users.as(" ")).toThrow(SqlBuildError);
  });

  it("infers rows from selected columns", () => {
    const query = users.select(users.id, users.name);
    expectTypeOf<RowOfQuery<typeof query>>().toExtend<{
      id: number;
      name: string;
    }>();
  });

  it("infers snake_case keys for star selections", () => {
    const query = users.select(users.star);
    expectTypeOf<RowOfQuery<typeof query>>().toExtend<{
      id: number;
      name: string;
      type_id: number;
    }>();
  });

  it("infers alias keys", () => {
    const query = users.select(users.name.as("userName"));
    expectTypeOf<RowOfQuery<typeof query>>().toExtend<{ userName: string }>();
  });
});
