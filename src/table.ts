import { SqlBuildError } from "./errors";
import { SqlExpression, StarSelector, attachColumn } from "./expression";
import type {
  ColumnRef,
  ComparisonValue,
  RenderContext,
  ScalarNode,
  SqlCondition,
  TableSource,
} from "./expression";
import { SqlQuery } from "./query";

/** A column definition passed to `table()`. `T` is the column's value type. */
export interface ColumnDef<T> {
  readonly __columnType?: T;
  readonly name?: string;
}

/** Declares a column. The SQL name defaults to the snake_cased property key. */
export function col<T>(name?: string): ColumnDef<T> {
  return { name };
}

export type ColumnDefs = Record<string, ColumnDef<unknown>>;

type CharKind<C extends string> = C extends
  | "0"
  | "1"
  | "2"
  | "3"
  | "4"
  | "5"
  | "6"
  | "7"
  | "8"
  | "9"
  ? "digit"
  : C extends Uppercase<C>
    ? C extends Lowercase<C>
      ? "other"
      : "upper"
    : C extends Lowercase<C>
      ? "lower"
      : "other";

type SnakePrev = "start" | "upper" | "lower" | "digit" | "other";

/**
 * Whether a `_` goes before an uppercase character: after a lowercase letter
 * or digit, or at the end of an acronym run followed by a lowercase letter
 * (`URLValue` → `url_value`). Mirrors the runtime `snakeCase` exactly.
 */
type SnakeUnderscore<Prev extends SnakePrev, Rest extends string> = Prev extends "lower" | "digit"
  ? "_"
  : Prev extends "upper"
    ? Rest extends `${infer Next}${string}`
      ? CharKind<Next> extends "lower"
        ? "_"
        : ""
      : ""
    : "";

type SnakeCaseImpl<
  S extends string,
  Prev extends SnakePrev,
> = S extends `${infer Head}${infer Rest}`
  ? CharKind<Head> extends "upper"
    ? `${SnakeUnderscore<Prev, Rest>}${Lowercase<Head>}${SnakeCaseImpl<Rest, "upper">}`
    : `${Head}${SnakeCaseImpl<Rest, CharKind<Head>>}`
  : S;

/** Converts a camelCase key to snake_case at the type level (see `snakeCase`). */
export type SnakeCase<S extends string> = SnakeCaseImpl<S, "start">;

/** The row shape produced by a table's columns. */
export type RowOf<C extends ColumnDefs> = {
  [K in keyof C as SnakeCase<K & string>]: C[K] extends ColumnDef<infer T> ? T : never;
};

/** The column properties exposed on a table instance. */
export type ColumnsOf<C extends ColumnDefs, TableName extends string = string> = {
  readonly [K in keyof C]: C[K] extends ColumnDef<infer T>
    ? SqlCol<T, SnakeCase<K & string>, TableName>
    : never;
};

export type SqlTableOf<C extends ColumnDefs, Name extends string = string> = SqlTable<
  RowOf<C>,
  Name
> &
  ColumnsOf<C, Name>;

/** An aliased scalar subquery usable in a `SELECT` list. */
export interface ScalarSelect<Alias extends string = string, T = unknown> extends ScalarNode<T> {
  readonly __scalarAlias: Alias;
}

/** Anything selectable in a `SELECT` list. */
export type SelectItem =
  | SqlExpression<unknown, string | undefined>
  | StarSelector<unknown>
  | ScalarSelect<string, unknown>;

/** The column properties exposed by a projected subquery. */
export type SubqueryColumns<Row, TableName extends string = string> = {
  readonly [K in keyof Row]: SqlCol<Row[K], K & string, TableName>;
};

type NullableValue<
  T,
  TableName extends string,
  Nullable extends string,
> = TableName extends Nullable ? T | null : T;

type NullableRow<
  Row,
  TableName extends string,
  Nullable extends string,
> = TableName extends Nullable ? { [K in keyof Row]: Row[K] | null } : Row;

/** The row contribution of a single selected item. */
export type RowFromItem<I, Nullable extends string = never> = I extends SqlCol<
  infer T,
  infer N,
  infer TN
>
  ? { [K in N]: NullableValue<T, TN, Nullable> }
  : I extends StarSelector<infer R, infer TN>
    ? NullableRow<R, TN, Nullable>
    : I extends ScalarSelect<infer A, infer T>
      ? { [K in A]: T }
      : I extends SqlExpression<infer T, infer A>
        ? [A] extends [string]
          ? { [K in A]: T }
          : { value: T }
        : never;

type UnionToIntersection<U> = (U extends unknown ? (arg: U) => void : never) extends (
  arg: infer I,
) => void
  ? I
  : never;

/** The combined row type of a `select(...)` call. */
export type RowFromItems<
  Items extends readonly [SelectItem, ...SelectItem[]],
  Nullable extends string = never,
> = UnionToIntersection<
  {
    [K in keyof Items]: RowFromItem<Items[K], Nullable>;
  }[number]
>;

type CharCategory = "upper" | "lower" | "digit" | "other";

function charCategory(char: string): CharCategory {
  if (char >= "0" && char <= "9") {
    return "digit";
  }
  if (char !== char.toLowerCase()) {
    return "upper";
  }
  if (char !== char.toUpperCase()) {
    return "lower";
  }
  return "other";
}

/**
 * Converts a camelCase key to snake_case. An underscore is inserted before an
 * uppercase letter that follows a lowercase letter or digit, or at the end of
 * an acronym run followed by a lowercase letter, so `userID` → `user_id`,
 * `URLValue` → `url_value`, and `ID` → `id`. Mirrors the type-level
 * `SnakeCase` exactly.
 */
export function snakeCase(input: string): string {
  let result = "";
  let prev: SnakePrev = "start";

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index] as string;
    const category = charCategory(char);
    if (category === "upper") {
      const next = index + 1 < input.length ? (input[index + 1] as string) : "";
      const nextIsLower = next !== "" && charCategory(next) === "lower";
      if (prev === "lower" || prev === "digit" || (prev === "upper" && nextIsLower)) {
        result += "_";
      }
      result += char.toLowerCase();
    } else {
      result += char;
    }
    prev = category;
  }

  return result;
}

/** Orders columns alphabetically, but moves id-style columns for the table first. */
function orderedColumns(
  columns: Iterable<SqlCol<unknown, string>>,
  tableName: string,
): readonly SqlCol<unknown, string>[] {
  const snakeTable = snakeCase(tableName);
  const compactTable = snakeTable.replace(/_/g, "");
  const idNames = new Set([
    "id",
    `${snakeTable}_id`,
    `${compactTable}id`,
    `${tableName.toLowerCase()}id`,
  ]);

  return [...columns].sort((left, right) => {
    const leftIsId = idNames.has(left.name);
    const rightIsId = idNames.has(right.name);
    if (leftIsId !== rightIsId) {
      return leftIsId ? -1 : 1;
    }
    return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
  });
}

/** A typed column reference. */
export class SqlCol<
  T,
  Name extends string = string,
  TableName extends string = string,
> extends SqlExpression<T> {
  declare readonly __colName?: Name;
  declare readonly __tableName?: TableName;

  constructor(
    readonly table: TableSource,
    readonly name: string,
    readonly key: string,
  ) {
    super();
  }

  render(ctx: RenderContext): string {
    return `${this.table.qualifiedName(ctx)}.${ctx.quote(this.name)}`;
  }

  override parameterName(): string {
    return `${this.table.referenceName()}_${this.name}`;
  }

  override eq(value: ComparisonValue<T>): SqlCondition {
    return super.eq(value);
  }

  override neq(value: ComparisonValue<T>): SqlCondition {
    return super.neq(value);
  }

  override gt(value: ComparisonValue<T>): SqlCondition {
    return super.gt(value);
  }

  override gte(value: ComparisonValue<T>): SqlCondition {
    return super.gte(value);
  }

  override lt(value: ComparisonValue<T>): SqlCondition {
    return super.lt(value);
  }

  override lte(value: ComparisonValue<T>): SqlCondition {
    return super.lte(value);
  }

  override in(values: readonly T[] | ScalarNode<T>): SqlCondition {
    return super.in(values);
  }

  override notIn(values: readonly T[] | ScalarNode<T>): SqlCondition {
    return super.notIn(values);
  }

  override between(lower: ComparisonValue<T>, upper: ComparisonValue<T>): SqlCondition {
    return super.between(lower, upper);
  }
}

/** A typed table. Columns are attached as properties by `table()`. */
export class SqlTable<Row = Record<string, unknown>, Name extends string = string>
  implements TableSource
{
  declare readonly __tableName?: Name;
  readonly star: StarSelector<Row, Name>;
  #name: string;
  #alias: string | undefined;
  #columns = new Map<string, SqlCol<unknown, string>>();

  constructor(name: string, alias?: string) {
    this.#name = name;
    this.#alias = alias;
    this.star = new StarSelector<Row, Name>(this, () =>
      orderedColumns(this.#columns.values(), this.#name),
    );
  }

  /** This table's columns in star-expansion order: id columns first, then alphabetical. */
  columns(): readonly ColumnRef[] {
    return this.star.columns();
  }

  qualifiedName(ctx: RenderContext): string {
    return ctx.quote(this.#alias ?? this.#name);
  }

  referenceName(): string {
    return this.#alias ?? this.#name;
  }

  renderSource(ctx: RenderContext): string {
    const base = ctx.quote(this.#name);
    return this.#alias ? `${base} as ${ctx.quote(this.#alias)}` : base;
  }

  select<const Items extends readonly [SelectItem, ...SelectItem[]]>(
    ...items: Items
  ): SqlQuery<RowFromItems<Items>, never, Name> {
    return SqlQuery.from(this).select(...items) as SqlQuery<RowFromItems<Items>, never, Name>;
  }

  as(alias: string): this {
    if (alias.trim() === "") {
      throw new SqlBuildError("alias must not be empty");
    }
    const clone = new SqlTable<Row, Name>(this.#name, alias);
    for (const [key, column] of this.#columns) {
      const rebound = new SqlCol<unknown, string>(clone, column.name, key);
      attachColumn(clone, key, rebound);
      clone.#columns.set(key, rebound);
    }
    return clone as this;
  }

  /** @internal Attaches a column property to the table. */
  _defineColumn(key: string, column: SqlCol<unknown, string>): void {
    attachColumn(this, key, column);
    this.#columns.set(key, column);
  }
}

/** Declares a table and its columns. */
export function table<const N extends string, const C extends ColumnDefs>(
  name: N,
  columns: C,
): SqlTableOf<C, N> {
  const instance = new SqlTable<RowOf<C>, N>(name);

  for (const [key, def] of Object.entries(columns)) {
    const column = new SqlCol<unknown, string>(instance, def.name ?? snakeCase(key), key);
    instance._defineColumn(key, column);
  }

  return instance as unknown as SqlTableOf<C, N>;
}
