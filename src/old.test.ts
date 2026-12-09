import { describe, expect, expectTypeOf, it } from "vitest";
import { and, exists, not, or } from "./conditions";
import { SqlBuildError } from "./errors";
import { avg, cast, coalesce, count, countDistinct, max, min, sum } from "./functions";
import type { SqlQuery } from "./query";
import { raw, sql } from "./raw";
import { col, table } from "./table";

type RowOfQuery<Q> = Q extends SqlQuery<infer R> ? R : never;

const business = table("business", {
  id: col<number>(),
  name: col<string>(),
  taxId: col<string>(),
});

const buusiness_dba = table("business_dba", {
  id: col<number>(),
  businessId: col<number>(),
  dba: col<string>(),
});

const finance = table("finance", {
  userId: col<number>(),
  businessId: col<number>(),
  balance: col<number>(),
});

describe("SqlQuery", () => {
  it("builds the original spec example", () => {
     const query = business.select(business.star).removeColumn(business.taxId);
     expect(query.toSql()).toEqual({
      sql:
        'select "business"."id", "business"."name" from "business"',
      params: { },
    });
  });
    it("expands star columns in id-first alphabetical order", () => {
    const user = table("user", {
      id: col<number>(),
      name: col<string>(),
      addressId: col<number>(),
      userTypeId: col<number>(),
      businessId: col<number>(),
      codeName:  col<string>(),
      remove: col<string>(),
    });

    const query = user.select(user.star).removeColumn(user.remove)

    expect(query.toSql().sql).toBe(
      'select "user"."id", '+
      '"user"."address_id", '+
      '"user"."business_id", '+
      '"user"."code_name", '+
      '"user"."name", '+
      '"user"."user_type_id" '+
      'from "user"'
    );
  });

});