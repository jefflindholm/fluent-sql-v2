import { SqlBuildError } from "./errors";
import { SqlExpression, StarSelector } from "./expression";
import type { ColumnRef, RenderContext, SqlCondition, SqlNode, TableSource } from "./expression";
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

/** Converts a camelCase key to snake_case at the type level. */
export type SnakeCase<
  S extends string,
  First extends boolean = true,
> = S extends `${infer Head}${infer Rest}`
  ? Head extends Uppercase<Head>
    ? Head extends Lowercase<Head>
      ? `${Head}${SnakeCase<Rest, false>}`
      : First extends true
        ? `${Lowercase<Head>}${SnakeCase<Rest, false>}`
        : `_${Lowercase<Head>}${SnakeCase<Rest, false>}`
    : `${Head}${SnakeCase<Rest, false>}`
  : S;

/** The row shape produced by a table's columns. */
export type RowOf<C extends ColumnDefs> = {
  [K in keyof C as SnakeCase<K & string>]: C[K] extends ColumnDef<infer T> ? T : never;
};

/** The column properties exposed on a table instance. */
export type ColumnsOf<C extends ColumnDefs> = {
  readonly [K in keyof C]: C[K] extends ColumnDef<infer T>
    ? SqlCol<T, SnakeCase<K & string>>
    : never;
};

export type SqlTableOf<C extends ColumnDefs> = SqlTable<RowOf<C>> & ColumnsOf<C>;

/** Anything selectable in a `SELECT` list. */
export type SelectItem = SqlExpression<unknown, string | undefined> | StarSelector<unknown>;

/** The row contribution of a single selected item. */
export type RowFromItem<I> = I extends SqlCol<infer T, infer N>
  ? { [K in N]: T }
  : I extends StarSelector<infer R>
    ? R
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
export type RowFromItems<Items extends readonly [SelectItem, ...SelectItem[]]> =
  UnionToIntersection<
    {
      [K in keyof Items]: RowFromItem<Items[K]>;
    }[number]
  >;

function snakeCase(input: string): string {
  return input.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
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
export class SqlCol<T, Name extends string = string> extends SqlExpression<T> {
  declare readonly __colName?: Name;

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

  override eq(value: T | SqlNode): SqlCondition {
    return super.eq(value);
  }

  override neq(value: T | SqlNode): SqlCondition {
    return super.neq(value);
  }

  override gt(value: T | SqlNode): SqlCondition {
    return super.gt(value);
  }

  override gte(value: T | SqlNode): SqlCondition {
    return super.gte(value);
  }

  override lt(value: T | SqlNode): SqlCondition {
    return super.lt(value);
  }

  override lte(value: T | SqlNode): SqlCondition {
    return super.lte(value);
  }

  override in(values: readonly T[] | SqlNode): SqlCondition {
    return super.in(values);
  }

  override notIn(values: readonly T[] | SqlNode): SqlCondition {
    return super.notIn(values);
  }

  override between(lower: T | SqlNode, upper: T | SqlNode): SqlCondition {
    return super.between(lower, upper);
  }
}

/** A typed table. Columns are attached as properties by `table()`. */
export class SqlTable<Row = Record<string, unknown>> implements TableSource {
  readonly star: StarSelector<Row>;
  #name: string;
  #alias: string | undefined;
  #columns = new Map<string, SqlCol<unknown, string>>();

  constructor(name: string, alias?: string) {
    this.#name = name;
    this.#alias = alias;
    this.star = new StarSelector<Row>(this, () =>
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
  ): SqlQuery<RowFromItems<Items>> {
    return SqlQuery.from(this).select(...items) as SqlQuery<RowFromItems<Items>>;
  }

  as(alias: string): this {
    if (alias.trim() === "") {
      throw new SqlBuildError("alias must not be empty");
    }
    const clone = new SqlTable<Row>(this.#name, alias);
    for (const [key, column] of this.#columns) {
      const rebound = new SqlCol<unknown, string>(clone, column.name, key);
      clone.#columns.set(key, rebound);
      (clone as unknown as Record<string, unknown>)[key] = rebound;
    }
    return clone as this;
  }

  /** @internal Attaches a column property to the table. */
  _defineColumn(key: string, column: SqlCol<unknown, string>): void {
    this.#columns.set(key, column);
    (this as unknown as Record<string, unknown>)[key] = column;
  }
}

/** Declares a table and its columns. */
export function table<const C extends ColumnDefs>(name: string, columns: C): SqlTableOf<C> {
  const instance = new SqlTable<RowOf<C>>(name);

  for (const [key, def] of Object.entries(columns)) {
    const column = new SqlCol<unknown, string>(instance, def.name ?? snakeCase(key), key);
    instance._defineColumn(key, column);
  }

  return instance as unknown as SqlTableOf<C>;
}
