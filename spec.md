# fluent-sql

A TypeScript library for building SQL statements in a fluent, type-safe style.

> **Original concept (verbatim):**
> I want to build a typescript library for building SQL statements, if a fluid style.
>
> ```ts
> let query = users.select(Users.star).where(users.id.eq(10)).left_join(user-types).on(user-types.id, users.type_id);
> ```
> where users is an instance of SqlTable and users.id is an instance of SqlCol, user-types(SqlTable) and user-types.id(SqlCol) and so forth.
>
> query is an instance of SqlQuery where I could add to to the where clause and create a new SqlQuery or add a join or even more items.
>
> like `new-query = query.select(user-types.name).left_join(address).on(address.user_id, users.id).select(address.line1)` adds the address table to the new query join on the fields and selecting the new fields
>
> I want it to support all the SQL functions for data like MIN, MAX, sub-queries, allows for HAVING and GROUP BY, etc as well.
>
> *(Note: the original examples use invalid identifiers `user-types` / `new-query` and mixed casing `Users.star` vs `users`; these are corrected below.)*

## Goals

- Fluent, chainable API for constructing SQL **SELECT** statements.
- **Immutable** queries: every builder call returns a new query and never mutates the original.
- **Parameterized** output (`{ sql, params }`) that is safe from injection.
- **Type-inferred result rows** from the columns/expressions passed to `select`.
- **Postgres-first**, with a dialect seam so other dialects can be added later.

## Non-goals (v1)

- `INSERT` / `UPDATE` / `DELETE` / DDL (table creation, migrations).
- Executing queries against a database (no connection/pool management).
- Multi-dialect support on day one (only a dialect interface to allow it later).
- Full ORM features: relations, lazy loading, result mapping/casting.

## Confirmed decisions

| Area | Decision |
| --- | --- |
| Statement scope | SELECT-first (joins, `GROUP BY`, `HAVING`, subqueries, set operations) |
| Method casing | camelCase (`leftJoin`, `groupBy`, `orderBy`) |
| Builder behavior | Immutable; every call returns a new `SqlQuery` |
| Output | `toSql(): { sql: string; params: Record<string, unknown> }` |
| Table definition | `table()` factory with typed `col<T>()` columns and `.star` |
| Result typing | Type-level row inference from `select(...)` |
| Dialect | Postgres-first, with a dialect seam |
| Query entry | `users.select(...)` with an implicit `FROM` |
| Repeated `where` | AND-accumulate |
| Identifier quoting | Always quote (`"users"."id"`) |
| v1 features | Subqueries, raw SQL, set operations, CTEs, window functions, aggregates + `GROUP BY` |
| Table aliasing | Supported: `users.as("u")` for self-joins and disambiguation |
| Validation timing | Build-time (throw on the offending builder call) |
| Query execution | Out of scope (pure builder, no DB coupling) |
| Column naming | Auto snake_case from the property key (`userId` → `"user_id"`), overridable |
| Select merging | Repeated `select()` accumulates; `table.star` expands to the full row type |
| Pretty printing | Yes, via a separate `toPrettySql()` |
| Base class | Drop `BaseObject`; use explicit copy-on-write |
| Test framework | Vitest |
| Build & module | tsup, dual ESM + CJS with declarations |

## Schema model

Tables and columns are declared once via factory helpers. Column names are snake_cased from the property keys and can be overridden.

```ts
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
```

Rules:

- `table(name, columns)` returns a `SqlTable<Row>` where `Row` is inferred from the column declarations.
- Each column is a `SqlCol<T>` exposing comparison/operator methods.
- `table.star` is a special selector that expands to every column of the table (never `table.*`) and yields the full `Row` type.
- Column SQL name is derived from the property key by converting camelCase to snake_case (`typeId` → `"type_id"`, `userId` → `"user_id"`, `line1` → `"line1"`). Acronym runs stay together and split before a trailing word: `userID` → `"user_id"`, `ID` → `"id"`, `URLValue` → `"url_value"`, `HTMLParser` → `"html_parser"`. The type-level `SnakeCase` and the runtime conversion are the same algorithm, so inferred row keys always match rendered column names. An explicit name overrides it: `col<number>("legacy_id")`.
- Column keys are attached as properties of the table (and, for subquery sources, of the aliased query). A key that is empty, or that would shadow an existing member of the table/subquery object (for example `as`, `select`, `star`, `columns`, `render`, `alias`, or `toString`), throws `SqlBuildError` at definition time instead of silently overwriting the member. The same applies to projected columns of a subquery used as a table source: duplicate projected keys (including two unaliased expressions, which both project as `value`) throw when the subquery is aliased.
- A table also acts as the entry point for a query (see "Query entry").
- `table.columns()` and `table.star.columns()` return the table's columns in display order: id-style columns (`id`, `<table>id`, or snake-cased `<table>_id`) first, then all remaining columns alphabetically.
- Tables support aliasing for self-joins and disambiguation: `users.as("manager")` returns an aliased table whose columns still render against the alias.

## Query builder API

### Query entry

A query starts from a table, which becomes the implicit `FROM`:

```ts
const query = users
  .select(users.star)
  .where(users.id.eq(10))
  .leftJoin(userTypes).on(userTypes.id, users.typeId);
```

Only the implicit-`FROM` form is supported in v1; `select().from(...)` is not part of the API.

### Selection

- `select(...cols)` appends columns/expressions to the `SELECT` list and returns a new query.
- `select()` can be called multiple times; selections accumulate.
- `select(table.star)` expands to every column of that table in display order; generated SQL never contains `table.*`.
- `removeColumn(col)` removes a selected column. If the selection includes the matching `table.star`, that star expands to the table's columns with the removed column omitted. Throws `SqlBuildError` naming the column when it is not in the selected column list, or when removal would leave no selected columns.
- Each selected item may be aliased with `.as("alias")`; aliases feed into the inferred row type.

```ts
const q = users.select(users.id, users.name);
// SqlQuery<{ id: number; name: string }>
```

### Aliasing

- Columns and expressions use `.as("alias")`: `users.name.as("userName")` renders `"users"."name" as "userName"` and infers `{ userName: string }`.
- Aggregates alias the same way: `count(users.id).as("total")`.
- Tables use `.as("alias")`: `users.as("u")` renders `from "users" as "u"`, and its columns render as `"u"."id"`. The aliased table keeps the original column types, so it works for self-joins.
- Queries used as table sources alias via `query.as("recent")`.
- Aliases must be non-empty; an empty alias throws `SqlBuildError` at build time.
- An alias is output-only: composing an aliased expression inside another expression strips the alias. That covers comparisons and other operators, arithmetic, `over(...)` (alias first, then `over`, then re-alias to rename), function arguments, `CASE` conditions and values, `where`/`having` conditions, and the `and`/`or`/`not` helpers. Applying `.as()` to an already-aliased expression keeps only the latest alias. Parameter naming also uses the unaliased column, so `users.name.as("n").eq("x")` binds `:users_name`, not an anonymous parameter.

### Filtering

- `where(condition)` appends a predicate (combined with `AND`).
- `and(condition)` / `or(condition)` for explicit boolean composition.
- Repeated `where` calls accumulate with `AND`.

### Joins

- `innerJoin(table)`, `leftJoin(table)`, `rightJoin(table)`, `fullJoin(table)`, `crossJoin(table)`.
- `on(leftCol, rightCol)` takes two columns and emits `left = right`.
- `using(col)` joins on a shared column name (Postgres); it requires at least one column.
- Cross joins take no `on()`/`using()` condition.
- A join must be completed with `on` or `using` before further clauses.

### Grouping & aggregates

- `groupBy(...cols)` (aliases are stripped).
- `having(condition)`.
- Aggregates: `count`, `countDistinct`, `min`, `max`, `sum`, `avg`.

### Ordering & pagination

- `orderBy(col, "asc" | "desc")` (aliases are stripped), with optional null ordering as a third argument: `orderBy(col, "asc", "first" | "last")`.
- `limit(n)`, `offset(n)`.

### Deduplication

- `distinct()`.
- `distinctOn(...cols)` (Postgres); aliases are stripped and at least one column is required.

### Subqueries

- A query can be aliased and used as a table in `FROM`/join: `query.as("recent")`.
- An aliased query in a select list renders a parenthesized scalar subquery: `users.select(adminType.as("admin_id"))`.
- Aliased subqueries expose their projected columns as properties (`recent.id`, `recent.name`) for later joins, filters, and selections.
- Column comparisons type-check scalar subqueries against the column type (`users.typeId.eq(idQuery)` is allowed; a string-valued subquery is rejected).
- `col.in(query)` / `col.in(values)` for `IN` predicates.
- `exists(query)` / `notExists(query)`.

### Set operations

- `union(query)`, `unionAll(query)`, `intersect(query)`, `except(query)`.
- The right-hand query is rendered parenthesized. Both sides must select the same number of columns (stars count as their expanded width).
- `orderBy` / `limit` / `offset` on the left query apply to the combined result.

### CTEs

- `with("name", query)` prepends a `WITH` clause; repeated calls accumulate in order.
- CTE names must be non-empty.

### Window functions

- `expr.over(...)` renders `expr over (...)`, e.g. `count(users.id).over(partitionBy(users.typeId))`.
- `partitionBy(...cols)` starts a window spec; `.orderBy(col, direction, nulls?)` can be chained on it.
- `over()` renders an empty window (`over ()`); `over(col, ...)` treats the arguments as partition columns.

### Raw escape hatch

- `raw(text, ...values)` with `?` placeholders for quick escape hatches. The number of placeholders must match the number of values.
- A tagged-template `sql\`...\`` helper that interpolates expressions as identifiers/SQL and plain values as bound parameters.
- Both helpers convert every interpolated/value argument through one rule: expressions render as bare SQL with any alias stripped, queries and aliased subqueries render as parenthesized scalar subqueries, and plain values are bound as parameters. Expression and query objects are therefore never bound into `params`.

## Conditions & operators

Column comparison methods on `SqlCol<T>`:

| Method | SQL |
| --- | --- |
| `eq(v)` / `neq(v)` | `=`, `<>` |
| `gt(v)` / `gte(v)` / `lt(v)` / `lte(v)` | `>`, `>=`, `<`, `<=` |
| `like(v)` / `ilike(v)` | `LIKE`, `ILIKE` |
| `in(values \| query)` / `notIn(...)` | `IN`, `NOT IN` |
| `between(a, b)` | `BETWEEN` |
| `isNull()` / `isNotNull()` | `IS NULL`, `IS NOT NULL` |

Rules:

- If the right-hand side is a `SqlCol`, it is rendered as an identifier (any alias on it is stripped); if it is a query, it renders as a parenthesized scalar subquery; otherwise it is bound as a named parameter (e.g. `:users_id`). The same conversion applies to function arguments and to expression values in `IN` lists, `BETWEEN` bounds, arithmetic, and `CASE` branches.
- Boolean composition uses standalone helpers: `and(a, b)`, `or(a, b)`, `not(a)`, with correct parenthesization/precedence.
- Conditions from repeated `where` calls are joined with `AND`.
- Subquery predicates use standalone helpers: `exists(query)` / `notExists(query)`.

## Expressions & functions

- Arithmetic: `add` / `subtract` (`sub`) / `multiply` (`mul`) / `divide` (`div`) methods render `+`, `-`, `*`, `/`; matching standalone helpers are exported. Nested arithmetic is parenthesized correctly.
- Aliasing: `.as("alias")` on any expression.
- Aggregates are standalone functions: `count(expr?)`, `countDistinct(expr)`, `min(expr)`, `max(expr)`, `sum(expr)`, `avg(expr)`.
- Conditional expressions: `caseWhen(condition, value)` / `caseExpression()`, chaining `.when(...)`, `.then(value)`, and `.else(value)`.
- Other functions: `coalesce`, `cast`, `concat`, `nullif`, `greatest`, `least`, `any`, `all`.
- String helpers: `lower`, `upper`, `trim`, `ltrim`, `rtrim`, `length`, `substring`, `replace`.
- Date helpers: `now`, `currentDate`, `currentTimestamp`, `dateTrunc`, `extract`.
- `orderBy` takes an explicit direction: `orderBy(col, "asc" | "desc")` (default `"asc"`), with optional null ordering.

## Immutability

- Every builder method returns a **new** `SqlQuery`; the original is never modified.
- Reusing a base query must not leak state:

```ts
const base = users.select(users.id);
const a = base.where(users.id.eq(1));
const b = base.where(users.id.eq(2)); // independent of `a`
```

- Internal cloning must be structural/explicit (copy-on-write), not a deep clone of arbitrary objects.

## Rendering & parameters

- `toSql()` returns `{ sql, params }`.
- `toCountSql()` returns the same `{ sql, params }` shape for counting result rows. Simple queries render `select count(*)` with the same joins and `WHERE` (ignoring `ORDER BY`); queries using `distinct`, `distinct on`, grouping, `having`, set operations, `limit`, or `offset` wrap the full statement: `select count(*) from (<sql>) as "count"`.
- Postgres placeholders are named: `:name`, `:name_2`, ... Names come from the compared column (`"users"."id" = :users_id`); aliased tables use their alias (`:u_id`). Binds with no column context fall back to `:p1`, `:p2`, ... Repeated names get a numeric suffix so every placeholder is unique.
- `params` is an object keyed by placeholder name: `{ users_id: 10 }`.
- Star selections are expanded to an explicit, ordered column list; `toSql()` never emits `SELECT *`.
- Identifiers are quoted with `"`.
- No inlined literals in `toSql()`.
- A separate `toPrettySql()` returns the same SQL formatted across multiple indented lines for debugging.

Example:

```ts
query.toSql();
// {
//   sql: 'select "users"."id", "users"."name", "users"."type_id" from "users" ' +
//        'left join "user_types" on "user_types"."id" = "users"."type_id" ' +
//        'where "users"."id" = :users_id',
//   params: { users_id: 10 },
// }
```

### Dialect seam

- A `Dialect` interface abstracts identifier quoting, placeholder naming/formatting, and dialect-specific syntax (e.g. `LIMIT` vs `TOP`, `ILIKE`).
- `postgres` is the default; `sqlite` / `sqlite3`, `mysql`, and `mssql` / `sqlserver` are also available.
- SQLite translates `ILIKE` to `LIKE` and rejects `DISTINCT ON`.
- MySQL uses backtick identifiers, translates `ILIKE` to `LIKE`, and rejects `DISTINCT ON`, `NULLS FIRST/LAST`, and `FULL JOIN`.
- MSSQL uses `[bracketed]` identifiers and `@name` placeholders, translates `ILIKE` to `LIKE`, rejects `DISTINCT ON` and `NULLS FIRST/LAST`, and renders pagination as `OFFSET ... FETCH NEXT ...`.
- Optional dialect hooks (`ilike`, `supportsDistinctOn`, `supportsNullsOrdering`, `supportsFullJoin`, `pagination`) leave room for more databases later.

## Typing

- `table()` infers `Row` from column types.
- `select(...)` accumulates selected expressions into the query's row type; repeated `select()` calls merge into one row type.
- `select(table.star)` expands to the table's full `Row` type.
- `toSql()` does not depend on row type.
- Aliased items use the alias as the key in the inferred row; aliased subqueries/joins contribute their projected columns.
- Aliased subqueries expose projected columns as typed properties (`recent.id`), and scalar subquery comparisons require a compatible value type.
- Outer joins apply `| null` to the null-extended side: left joins nullify the joined table, right joins nullify the preserved left side, and full joins nullify both. Inner and cross joins stay non-nullable.
- Selecting multiple stars intersects their rows; overlapping keys with compatible types keep that type, while incompatible overlaps become `never`.

```ts
const q = users
  .select(users.id, users.name)
  .leftJoin(addresses).on(addresses.userId, users.id)
  .select(addresses.line1);

// Desired: SqlQuery<{ id: number; name: string; line1: string | null }>
```

## Error handling & validation

Invalid queries throw **at build time**, on the offending builder call:

- Joining without completing `on`/`using` before the next clause.
- Rendering a query with no selection, an empty `IN` list or `using()` column list, and empty aliases, CTE names, or column keys.
- Column keys (on tables) and projected column keys (on aliased subqueries used as table sources) that collide with a reserved member name or with each other.
- Errors use a dedicated `SqlBuildError` (or subclass) with a descriptive message.

## Project & tooling

- **Package name:** `fluent-sql`.
- **License:** MIT.
- **Tests:** Vitest.
- **Build:** tsup, emitting dual ESM + CJS with `.d.ts` declarations.
- **Lint/format:** Biome (single tool, minimal config).
- **CI:** GitHub Actions running typecheck, tests, and build on push/PR.
- **Base class:** `base-object.ts` (`BaseObject` / deep-clone) is dropped; builders use explicit copy-on-write.

## Roadmap

Order of work after the v1 core:

1. **Correctness fixes**
   - [x] `crossJoin` must not require `on()`/`using()`, and `on()`/`using()` must reject cross joins.
   - [x] A subquery on the right-hand side of a comparison must render `(select ...)`, not bind the query object.
   - [x] `GROUP BY`/`ORDER BY` must strip aliases (no `AS` inside those clauses).
   - [x] `using()` must reject an empty column list.
   - [x] `raw()` must validate that every `?` has a matching value and vice versa.
2. **Finish spec v1** 
   — [x] set operations, CTEs, window functions, `distinctOn`, `toPrettySql`.
3. **Subquery ergonomics** 
   — [x] scalar subqueries in `SELECT`, scalar comparison typing, projected columns on `SubquerySource`.
4. **Expression library** 
   — [x] arithmetic, `CASE`, string/date functions, `ANY`/`ALL`, `NULLIF`/`GREATEST`/`LEAST`.
5. **Typing** 
   — [x] outer-join nullability (`| null`), overlapping `star` keys.
6. **Second dialect** 
   — [x] SQLite, MySQL, and Microsoft SQL Server; dialect seam extended for `ILIKE`, `DISTINCT ON`, null ordering, full joins, and pagination syntax.
7. **Correctness hardening**
   — [x] Type-level and runtime `snake_case` conversion agree on acronyms/initialisms (`userID`, `URLValue`).
   — [x] Composing an aliased expression (comparisons, arithmetic, `over()`, function arguments, `where`/`having`, `CASE`) strips the alias instead of emitting invalid SQL; repeated `.as()` keeps only the latest alias.
   — [x] One value-to-node conversion for function arguments, `raw()`, and the `sql` tag: expressions render bare, subqueries render parenthesized, plain values bind — objects are never bound as parameters.
   — [x] Table column keys and subquery projected keys that would shadow reserved members (or duplicate each other) throw `SqlBuildError` at build time.
   — [x] Removed the leftover `src/old.test.ts` scratch file that broke `typecheck`/`lint` in CI.

## Open questions

### Resolved

- [x] Statement scope → SELECT-first.
- [x] Method casing → camelCase.
- [x] Builder behavior → immutable.
- [x] Output shape → `{ sql, params }`.
- [x] Table definition → `table()` factory + `col<T>()` + `.star`.
- [x] Result typing → type inference.
- [x] Dialect → Postgres-first with a dialect seam.
- [x] Query entry → implicit `FROM` via `users.select(...)`.
- [x] Repeated `where` → AND-accumulate.
- [x] Identifier quoting → always quote.
- [x] v1 features → subqueries, raw SQL, set operations, CTEs, window functions, aggregates + `GROUP BY`.
- [x] Table aliasing → `users.as("u")` in v1.
- [x] Validation timing → build-time.
- [x] Query execution → out of scope.
- [x] Column naming → auto snake_case with explicit override.
- [x] Select merging → accumulate; `star` expands.
- [x] Pretty printing → separate `toPrettySql()`.
- [x] Base class → drop `BaseObject`, use copy-on-write.
- [x] Test framework → Vitest.
- [x] Build & module → tsup, dual ESM + CJS.
- [x] Package name → `fluent-sql`.
- [x] License → MIT.
- [x] Lint/format → Biome.
- [x] CI → GitHub Actions.

### To decide

_None remaining — the spec is ready for implementation._
