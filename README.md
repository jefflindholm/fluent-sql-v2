# fluent-sql

A type-safe, immutable, fluent SQL `SELECT` builder for TypeScript. Postgres-first, with a small dialect seam for adding other databases later.

- Immutable query builders
- Parameterized SQL with named placeholders
- Type-inferred result rows
- Joins, subqueries, set operations, CTEs, and window functions
- Aggregates, arithmetic, `CASE`, and string/date helpers
- Explicit column lists instead of `SELECT *`

## Installation

```bash
npm install fluent-sql
```

## Quick start

Define tables once, then build queries from them.

```ts
import { col, table } from "fluent-sql";

const users = table("users", {
  id: col<number>(),
  name: col<string>(),
  typeId: col<number>(),
  managerId: col<number>(),
});

const userTypes = table("user_types", {
  id: col<number>(),
  name: col<string>(),
});

const query = users
  .select(users.star)
  .where(users.id.eq(10))
  .leftJoin(userTypes)
  .on(userTypes.id, users.typeId);

query.toSql();
```

```ts
{
  sql:
    'select "users"."id", "users"."manager_id", "users"."name", "users"."type_id" from "users" ' +
    'left join "user_types" on "user_types"."id" = "users"."type_id" ' +
    'where "users"."id" = :users_id',
  params: { users_id: 10 },
}
```

`toSql()` returns `{ sql, params }`. Parameters use named placeholders and `params` is an object keyed by placeholder name.

## Schema model

### Columns

Column SQL names are snake-cased from the property key. Use an explicit name when needed.

```ts
const accounts = table("accounts", {
  id: col<number>(),
  displayName: col<string>(),           // "display_name"
  legacyId: col<number>("old_id"),      // "old_id"
});
```

Acronym runs stay together and split before a trailing word, identically in the inferred row types and the rendered SQL: `userID` → `"user_id"`, `ID` → `"id"`, `URLValue` → `"url_value"`.

Column keys become properties of the table object, so a key that would shadow an existing table member (`as`, `select`, `star`, `columns`, `toString`, …), an empty key, or — on a subquery used as a table source — a projected key that is duplicated or reserved (such as `alias` or `render`) throws `SqlBuildError` at definition time.

### Star selections

`table.star` expands to every column of the table. It never renders `table.*`.

Columns are ordered with id-style columns first, then alphabetically. `table.columns()` and `table.star.columns()` return that order.

```ts
const user = table("user", {
  userId: col<number>(),
  name: col<string>(),
  addressId: col<number>(),
  userTypeId: col<number>(),
});

user.columns().map((column) => column.name);
// ["user_id", "address_id", "name", "user_type_id"]
```

### Table aliases

```ts
const manager = users.as("manager");

const query = users
  .select(users.name, manager.name.as("manager_name"))
  .leftJoin(manager)
  .on(manager.id, users.managerId);
```

```sql
select "users"."name", "manager"."name" as "manager_name"
from "users"
left join "users" as "manager" on "manager"."id" = "users"."manager_id"
```

## Querying

### Selecting columns and aliases

```ts
users.select(users.name.as("userName"), users.typeId.as("type"));
```

```sql
select "users"."name" as "userName", "users"."type_id" as "type" from "users"
```

Repeated `select()` calls accumulate.

Aliases are output-only: composing an aliased expression inside another one — a comparison, arithmetic, `over(...)`, a function argument, a `CASE` condition, or a `where`/`having` predicate — strips the alias instead of emitting it mid-expression. Applying `.as()` twice keeps only the latest alias.

```ts
users.select(users.id).where(users.name.as("n").eq("x"));
// where "users"."name" = :users_name   (alias stripped; named after the column)
```

### Filtering

```ts
users
  .select(users.id)
  .where(users.name.like("%jeff%"))
  .where(users.id.in([1, 2, 3]))
  .where(users.id.between(1, 10))
  .where(users.typeId.isNotNull());
```

```ts
{
  sql:
    'select "users"."id" from "users" where ' +
    '"users"."name" like :users_name ' +
    'and "users"."id" in (:users_id, :users_id_2, :users_id_3) ' +
    'and "users"."id" between :users_id_4 and :users_id_5 ' +
    'and "users"."type_id" is not null',
  params: {
    users_name: "%jeff%",
    users_id: 1,
    users_id_2: 2,
    users_id_3: 3,
    users_id_4: 1,
    users_id_5: 10,
  },
}
```

Available column comparisons: `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `like`, `ilike`, `in`, `notIn`, `between`, `isNull`, `isNotNull`.

Boolean composition:

```ts
import { and, not, or } from "fluent-sql";

users.select(users.id).where(
  and(
    users.id.gt(0),
    not(users.name.isNull()),
    or(users.typeId.eq(1), users.typeId.eq(2)),
  ),
);
```

### Joins

```ts
const addresses = table("addresses", {
  userId: col<number>(),
  line1: col<string>(),
});

users
  .select(users.id, addresses.line1)
  .leftJoin(addresses)
  .on(addresses.userId, users.id);
```

```sql
select "users"."id", "addresses"."line1"
from "users"
left join "addresses" on "addresses"."user_id" = "users"."id"
```

Join methods: `innerJoin`, `leftJoin`, `rightJoin`, `fullJoin`, `crossJoin`.

- `on(left, right)` renders `left = right`.
- `using(...columns)` renders a `USING (...)` clause.
- Cross joins take no `on()` / `using()`.
- A non-cross join must be completed before adding another clause.

Outer joins also affect the inferred row types:

```ts
const q = users
  .select(users.id)
  .leftJoin(addresses)
  .on(addresses.userId, users.id)
  .select(addresses.line1);

// { id: number; line1: string | null }
```

### Grouping, aggregates, ordering, and pagination

```ts
import { count } from "fluent-sql";

users
  .select(users.typeId, count(users.id).as("total"))
  .groupBy(users.typeId)
  .having(count(users.id).gt(2))
  .orderBy(users.typeId, "desc")
  .limit(10);
```

```ts
{
  sql:
    'select "users"."type_id", count("users"."id") as "total" from "users" ' +
    'group by "users"."type_id" having count("users"."id") > :p1 ' +
    'order by "users"."type_id" desc limit 10',
  params: { p1: 2 },
}
```

Aggregate helpers: `count`, `countDistinct`, `min`, `max`, `sum`, `avg`.

`orderBy` supports optional null ordering:

```ts
users.select(users.id).orderBy(users.name, "asc", "last");
// order by "users"."name" asc nulls last
```

### Deduplication

```ts
users.select(users.id).distinct();

users
  .select(users.id, users.typeId)
  .distinctOn(users.typeId)
  .orderBy(users.typeId);
```

```sql
select distinct on ("users"."type_id") "users"."id", "users"."type_id"
from "users"
order by "users"."type_id" asc
```

### Removing a selected column

```ts
users.select(users.star).removeColumn(users.typeId);
```

```sql
select "users"."id", "users"."manager_id", "users"."name" from "users"
```

If the selection includes the matching `table.star`, the star is expanded with the removed column omitted. Removing a column that is not selected throws `SqlBuildError`.

## Subqueries

### Scalar subqueries in `SELECT`

```ts
const adminType = userTypes
  .select(userTypes.id)
  .where(userTypes.name.eq("admin"));

users.select(users.id, adminType.as("admin_id"));
```

```ts
{
  sql:
    'select "users"."id", ' +
    '(select "user_types"."id" from "user_types" ' +
    'where "user_types"."name" = :user_types_name) as "admin_id" ' +
    'from "users"',
  params: { user_types_name: "admin" },
}
```

### Subqueries as table sources

```ts
const recent = users
  .select(users.id, users.name)
  .as("recent");

users
  .select(users.id, recent.name)
  .innerJoin(recent)
  .on(recent.id, users.id)
  .where(recent.id.gt(0));
```

```ts
{
  sql:
    'select "users"."id", "recent"."name" from "users" ' +
    'inner join (select "users"."id", "users"."name" from "users") as "recent" ' +
    'on "recent"."id" = "users"."id" ' +
    'where "recent"."id" > :recent_id',
  params: { recent_id: 0 },
}
```

Projected columns are exposed as typed properties:

```ts
recent.id;   // SqlCol<number, "id", "recent">
recent.name; // SqlCol<string, "name", "recent">
```

### Subquery comparisons

Scalar subqueries are type-checked against the compared column.

```ts
const idQuery = userTypes.select(userTypes.id);

users.select(users.id).where(users.id.eq(idQuery));
// where "users"."id" = (select "user_types"."id" from "user_types")
```

A string-valued subquery cannot be compared to a number column.

## Set operations

```ts
const active = users.select(users.id).where(users.id.gt(0));
const inactive = users.select(users.id).where(users.id.lt(0));

active.union(inactive).orderBy(users.id);
```

```ts
{
  sql:
    'select "users"."id" from "users" where "users"."id" > :users_id ' +
    'union (select "users"."id" from "users" where "users"."id" < :users_id_2) ' +
    'order by "users"."id" asc',
  params: { users_id: 0, users_id_2: 0 },
}
```

Also available: `unionAll`, `intersect`, and `except`. Both sides must select the same number of columns.

## CTEs

```ts
users
  .select(users.id)
  .with("recent_users", users.select(users.id).where(users.id.gt(0)));
```

```ts
{
  sql:
    'with "recent_users" as ' +
    '(select "users"."id" from "users" where "users"."id" > :users_id) ' +
    'select "users"."id" from "users"',
  params: { users_id: 0 },
}
```

Repeated `with()` calls accumulate in order.

## Window functions

```ts
import { count, partitionBy } from "fluent-sql";

users.select(
  users.typeId,
  count(users.id).over(partitionBy(users.typeId)).as("total"),
);
```

```sql
select "users"."type_id", count("users"."id") over (partition by "users"."type_id") as "total" from "users"
```

Window specs can also order:

```ts
sum(users.id).over(partitionBy(users.typeId).orderBy(users.id, "desc"));
```

`over()` renders an empty window. `over(users.typeId)` treats arguments as partition columns.

## Expressions and functions

### Arithmetic

```ts
users.select(users.id.add(1).multiply(2).as("score"));
```

```ts
{
  sql: 'select ("users"."id" + :users_id) * :users_id_2 as "score" from "users"',
  params: { users_id: 1, users_id_2: 2 },
}
```

Methods: `add`, `subtract` / `sub`, `multiply` / `mul`, `divide` / `div`. Standalone helpers with the same names are also exported.

### CASE

```ts
import { caseWhen } from "fluent-sql";

users.select(
  caseWhen(users.id.gt(10), "big")
    .when(users.id.gt(5), "medium")
    .else("small")
    .as("size"),
);
```

```ts
{
  sql:
    'select case when "users"."id" > :users_id then :p1 ' +
    'when "users"."id" > :users_id_2 then :p2 else :p3 end as "size" from "users"',
  params: {
    users_id: 10,
    p1: "big",
    users_id_2: 5,
    p2: "medium",
    p3: "small",
  },
}
```

Also supported: `caseWhen(condition).then(value).else(value)` and `caseExpression()`.

### String and date helpers

```ts
import {
  concat,
  currentDate,
  dateTrunc,
  extract,
  lower,
  upper,
} from "fluent-sql";

users.select(
  upper(users.name).as("upper_name"),
  lower(users.name).as("lower_name"),
  concat(users.name, "-", "suffix").as("label"),
);
```

```ts
{
  sql:
    'select upper("users"."name") as "upper_name", ' +
    'lower("users"."name") as "lower_name", ' +
    'concat("users"."name", :p1, :p2) as "label" from "users"',
  params: { p1: "-", p2: "suffix" },
}
```

String helpers: `lower`, `upper`, `trim`, `ltrim`, `rtrim`, `length`, `concat`, `substring`, `replace`.

Date helpers: `now`, `currentDate`, `currentTimestamp`, `dateTrunc`, `extract`.

```ts
const events = table("events", {
  id: col<number>(),
  createdAt: col<string>(),
});

events.select(
  dateTrunc("day", events.createdAt).as("day"),
  extract("year", events.createdAt).as("year"),
);
```

```ts
{
  sql:
    'select date_trunc(:p1, "events"."created_at") as "day", ' +
    'extract(year from "events"."created_at") as "year" from "events"',
  params: { p1: "day" },
}
```

### Value and set helpers

```ts
import { all, any, greatest, least, nullif } from "fluent-sql";

users.select(
  nullif(users.typeId, 0).as("type_id"),
  greatest(users.id, users.typeId).as("max_id"),
  least(users.id, users.typeId).as("min_id"),
);

const subquery = userTypes.select(userTypes.id);

users.select(users.id).where(users.id.eq(any([1, 2, 3])));
users.select(users.id).where(users.id.eq(any(subquery)));
```

## Output

### Named parameters

Placeholder names are derived from the compared column, with a numeric suffix for repeats. Binds without a column context use `:p1`, `:p2`, ...

```ts
const { sql, params } = users
  .select(users.id)
  .where(users.id.eq(10))
  .toSql();

// sql:    select "users"."id" from "users" where "users"."id" = :users_id
// params: { users_id: 10 }
```

### Counting result rows

`toCountSql()` returns `{ sql, params }` for counting the rows the query would return.

```ts
users
  .select(users.id)
  .leftJoin(addresses)
  .on(addresses.userId, users.id)
  .where(users.id.gt(0))
  .toCountSql();
```

```ts
{
  sql:
    'select count(*) from "users" ' +
    'left join "addresses" on "addresses"."user_id" = "users"."id" ' +
    'where "users"."id" > :users_id',
  params: { users_id: 0 },
}
```

Queries using `distinct`, `distinct on`, grouping, `having`, set operations, `limit`, or `offset` are counted through a subquery so the count matches the actual result rows.

### Pretty SQL

`toPrettySql()` returns multi-line indented SQL for debugging.

```ts
users
  .select(users.id, users.name)
  .leftJoin(userTypes)
  .on(userTypes.id, users.typeId)
  .where(users.id.eq(1))
  .orderBy(users.name)
  .limit(10)
  .toPrettySql();
```

```sql
select "users"."id",
  "users"."name"
from "users"
left join "user_types" on "user_types"."id" = "users"."type_id"
where "users"."id" = :users_id
order by "users"."name" asc
limit 10
```

## Type safety

- `table()` infers row shapes from column definitions.
- `select()` accumulates selected columns and expressions into the query row type.
- Star selections expand to the table's row type.
- Aliased subqueries expose projected columns with their types.
- Scalar subquery comparisons require compatible value types.
- Outer joins apply `| null` to the null-extended side:
  - left join → joined table columns become nullable
  - right join → preserved left-side columns become nullable
  - full join → both sides become nullable
  - inner/cross joins remain non-nullable
- Overlapping star keys intersect. Compatible types keep their type; incompatible overlaps become `never`.

```ts
const q = users
  .select(users.id, users.name)
  .leftJoin(addresses).on(addresses.userId, users.id)
  .select(addresses.line1);

// SqlQuery<{ id: number; name: string; line1: string | null }>
```

## Validation

Invalid queries throw `SqlBuildError` at build time.

```ts
users.id.in([]);
// SqlBuildError: in() requires at least one value

users.select(users.id).leftJoin(userTypes).toSql();
// SqlBuildError: join requires on() or using() before adding another clause

users.select(users.id).removeColumn(users.name);
// SqlBuildError: column "name" is not in the selected column list

raw("? = ?", 1);
// SqlBuildError: raw() received 1 value(s) for 2 placeholder(s)

table("bad", { as: col<number>() });
// SqlBuildError: column "as" conflicts with a reserved property name

users.select(users.id.as("alias")).as("recent");
// SqlBuildError: column "alias" conflicts with a reserved property name
```

Other validated cases include empty `using()`, empty `and()`/`or()` groups, empty CTE names, empty `distinctOn()`/`partitionBy()`, mismatched set-operation column counts, negative `limit`/`offset`, empty column keys, and duplicate projected columns on a subquery used as a table source.

## Raw SQL escape hatches

```ts
import { raw, sql } from "fluent-sql";

users
  .select(users.id)
  .where(sql`lower(${users.name}) = ${"jeff"}`)
  .where(raw("upper(name) = ?", "JEFF"));
```

```ts
{
  sql:
    'select "users"."id" from "users" where ' +
    'lower("users"."name") = :p1 and upper(name) = :p2',
  params: { p1: "jeff", p2: "JEFF" },
}
```

`raw()` validates that every `?` has a matching value.

Interpolated values follow one rule in both helpers (and in function arguments and comparison operands): expressions render as bare SQL with any alias stripped, queries render as parenthesized scalar subqueries, and plain values are bound as parameters — expression/query objects are never bound into `params`.

```ts
const admins = userTypes.select(userTypes.id).where(userTypes.name.eq("admin"));

users
  .select(users.id)
  .where(sql`${users.typeId} = ${admins}`)
  .where(raw("name = ?", users.name));
```

```sql
select "users"."id" from "users"
where "users"."type_id" = (select "user_types"."id" from "user_types" where "user_types"."name" = :user_types_name)
and name = "users"."name"
```

## Dialect seam

The library ships with `postgres` (the default), `sqlite` / `sqlite3`, `mysql`, and `mssql` / `sqlserver`.

```ts
import { mssql, mysql, postgres, sqlite } from "fluent-sql";

query.toSql();         // postgres
query.toSql(sqlite);   // sqlite
query.toSql(mysql);    // MySQL
query.toSql(mssql);    // Microsoft SQL Server
```

Dialect differences:

| Dialect | Identifiers | Placeholders | Notes |
| --- | --- | --- | --- |
| `postgres` | `"name"` | `:name` | Supports `ILIKE` and `DISTINCT ON` |
| `sqlite` | `"name"` | `:name` | `ILIKE` → `LIKE`; rejects `DISTINCT ON` |
| `mysql` | `` `name` `` | `:name` | `ILIKE` → `LIKE`; rejects `DISTINCT ON`, `NULLS FIRST/LAST`, and `FULL JOIN`; uses `LIMIT`/`OFFSET` |
| `mssql` | `[name]` | `@name` | `ILIKE` → `LIKE`; rejects `DISTINCT ON` and `NULLS FIRST/LAST`; `limit`/`offset` render as `OFFSET ... FETCH NEXT ...` |

A dialect controls identifier quoting, placeholder formatting, and optional syntax differences:

```ts
import type { Dialect } from "fluent-sql";

const dialect: Dialect = {
  name: "postgres",
  quoteIdentifier: (identifier) => `"${identifier.replace(/"/g, '""')}"`,
  placeholder: (name) => `:${name}`,
  // Optional:
  ilike: (left, right) => `${left} ilike ${right}`,
  supportsDistinctOn: true,
  supportsNullsOrdering: true,
  supportsFullJoin: true,
  pagination: (limit, offset) => {
    if (limit === undefined && offset === undefined) return undefined;
    const parts: string[] = [];
    if (limit !== undefined) parts.push(`limit ${limit}`);
    if (offset !== undefined) parts.push(`offset ${offset}`);
    return { clause: parts.join(" ") };
  },
};

query.toSql(dialect);
```

## Development

```bash
npm test          # Vitest
npm run typecheck # tsc --noEmit
npm run lint      # Biome
npm run build     # tsup (ESM + CJS + declarations)
```
