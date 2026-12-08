import { describe, expect, expectTypeOf, it } from "vitest";
import type { SqlQuery } from "./query";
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

  it("renders qualified columns and the star selector", () => {
    const query = users.select(users.star).where(users.id.eq(10));

    expect(query.toSql()).toEqual({
      sql: 'select "users".* from "users" where "users"."id" = $1',
      params: [10],
    });
  });

  it("renders table aliases", () => {
    const u = users.as("u");
    const query = u.select(u.star).where(u.id.eq(1));

    expect(query.toSql()).toEqual({
      sql: 'select "u".* from "users" as "u" where "u"."id" = $1',
      params: [1],
    });
  });

  it("infers rows from selected columns", () => {
    const query = users.select(users.id, users.name);
    expectTypeOf<RowOfQuery<typeof query>>().toMatchTypeOf<{
      id: number;
      name: string;
    }>();
  });

  it("infers snake_case keys for star selections", () => {
    const query = users.select(users.star);
    expectTypeOf<RowOfQuery<typeof query>>().toMatchTypeOf<{
      id: number;
      name: string;
      type_id: number;
    }>();
  });

  it("infers alias keys", () => {
    const query = users.select(users.name.as("userName"));
    expectTypeOf<RowOfQuery<typeof query>>().toMatchTypeOf<{ userName: string }>();
  });
});
