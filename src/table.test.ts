import { describe, expect, expectTypeOf, it } from "vitest";
import { SqlBuildError } from "./errors";
import type { SqlQuery } from "./query";
import type { SqlCol } from "./table";
import { col, snakeCase, table } from "./table";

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

  it("converts acronyms and initialisms consistently at runtime and type level", () => {
    const things = table("things", {
      userID: col<number>(),
      URLValue: col<string>(),
      HTMLParser: col<string>(),
      myURL: col<string>(),
      line1: col<string>(),
      a1B: col<number>(),
      PascalCase: col<string>(),
    });

    expect(things.userID.name).toBe("user_id");
    expect(things.URLValue.name).toBe("url_value");
    expect(things.HTMLParser.name).toBe("html_parser");
    expect(things.myURL.name).toBe("my_url");
    expect(things.line1.name).toBe("line1");
    expect(things.a1B.name).toBe("a1_b");
    expect(things.PascalCase.name).toBe("pascal_case");

    expectTypeOf(things.userID).toEqualTypeOf<SqlCol<number, "user_id", "things">>();
    expectTypeOf(things.URLValue).toEqualTypeOf<SqlCol<string, "url_value", "things">>();
    expectTypeOf(things.HTMLParser).toEqualTypeOf<SqlCol<string, "html_parser", "things">>();

    const query = things.select(things.star);
    expectTypeOf<RowOfQuery<typeof query>>().toExtend<{
      user_id: number;
      url_value: string;
      html_parser: string;
      my_url: string;
    }>();
    expect(query.toSql().sql).toContain('"things"."url_value"');

    expect(snakeCase("ID")).toBe("id");
    expect(snakeCase("")).toBe("");
    expect(snakeCase("already_snake")).toBe("already_snake");
  });

  it("rejects column keys that conflict with table members", () => {
    expect(() => table("bad", { as: col<number>() })).toThrow(/conflicts with a reserved property/);
    expect(() => table("bad", { star: col<number>() })).toThrow(
      /conflicts with a reserved property/,
    );
    expect(() => table("bad", { select: col<number>() })).toThrow(
      /conflicts with a reserved property/,
    );
    expect(() => table("bad", { columns: col<number>() })).toThrow(
      /conflicts with a reserved property/,
    );
    expect(() => table("bad", { "": col<number>() })).toThrow(/must not be empty/);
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
