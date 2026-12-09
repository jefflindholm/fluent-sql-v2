import type { Dialect } from "./dialect";
import { SqlBuildError } from "./errors";

/** Collects bound parameters while rendering a statement. */
export class RenderContext {
  readonly params: Record<string, unknown> = {};
  readonly dialect: Dialect;
  private readonly names = new Set<string>();
  private anonymous = 0;

  constructor(dialect: Dialect) {
    this.dialect = dialect;
  }

  /** Binds a value under `name`, or an anonymous `pN` name when none is given. */
  bind(value: unknown, name?: string): string {
    const parameter = name ? this.uniqueName(sanitizeName(name)) : this.anonymousName();
    this.params[parameter] = value;
    return this.dialect.placeholder(parameter);
  }

  quote(identifier: string): string {
    return this.dialect.quoteIdentifier(identifier);
  }

  private uniqueName(base: string): string {
    let candidate = base;
    let suffix = 1;
    while (this.names.has(candidate)) {
      suffix += 1;
      candidate = `${base}_${suffix}`;
    }
    this.names.add(candidate);
    return candidate;
  }

  private anonymousName(): string {
    let candidate: string;
    do {
      this.anonymous += 1;
      candidate = `p${this.anonymous}`;
    } while (this.names.has(candidate));
    this.names.add(candidate);
    return candidate;
  }
}

function sanitizeName(name: string): string {
  const sanitized = name.replace(/[^A-Za-z0-9_]/g, "_");
  return /^[A-Za-z_]/.test(sanitized) ? sanitized : `p_${sanitized}`;
}

/** Anything that can render itself to SQL. */
export interface SqlNode {
  render(ctx: RenderContext): string;
}

/** A table-like source usable in `FROM` and joins. */
export interface TableSource {
  /** Unquoted table name or alias, used for parameter naming. */
  referenceName(): string;
  /** How the source is referenced in expressions (alias if present, otherwise name). */
  qualifiedName(ctx: RenderContext): string;
  /** How the source appears in `FROM`/`JOIN`, including `AS alias`. */
  renderSource(ctx: RenderContext): string;
}

/**
 * Base class for typed expressions. `T` is the value type, `Alias` is the
 * output key once `.as(...)` has been applied (used for row inference).
 */
export abstract class SqlExpression<T = unknown, Alias extends string | undefined = undefined>
  implements SqlNode
{
  declare readonly __exprType?: T;
  declare readonly __exprAlias?: Alias;

  abstract render(ctx: RenderContext): string;

  /** Base name for a bound parameter; columns override this with their name. */
  parameterName(): string | undefined {
    return undefined;
  }

  as<A extends string>(alias: A): SqlExpression<T, A> {
    if (alias.trim() === "") {
      throw new SqlBuildError("alias must not be empty");
    }
    return new AliasedExpression<T, A>(this, alias);
  }

  eq(value: unknown): SqlCondition {
    return comparison(this, "=", value);
  }

  neq(value: unknown): SqlCondition {
    return comparison(this, "<>", value);
  }

  gt(value: unknown): SqlCondition {
    return comparison(this, ">", value);
  }

  gte(value: unknown): SqlCondition {
    return comparison(this, ">=", value);
  }

  lt(value: unknown): SqlCondition {
    return comparison(this, "<", value);
  }

  lte(value: unknown): SqlCondition {
    return comparison(this, "<=", value);
  }

  like(pattern: string): SqlCondition {
    return comparison(this, "like", pattern);
  }

  ilike(pattern: string): SqlCondition {
    return comparison(this, "ilike", pattern);
  }

  in(values: readonly unknown[] | SqlNode): SqlCondition {
    return inComparison(this, values);
  }

  notIn(values: readonly unknown[] | SqlNode): SqlCondition {
    return inComparison(this, values, true);
  }

  between(lower: unknown, upper: unknown): SqlCondition {
    return betweenComparison(this, lower, upper);
  }

  isNull(): SqlCondition {
    return isNullComparison(this, false);
  }

  isNotNull(): SqlCondition {
    return isNullComparison(this, true);
  }
}

/** Any expression, including aliased ones, for clauses that strip aliases. */
export type AnyExpression = SqlExpression<unknown, string | undefined>;

export class AliasedExpression<T, A extends string> extends SqlExpression<T, A> {
  constructor(
    private readonly source: SqlNode,
    readonly alias: A,
  ) {
    super();
  }

  get inner(): SqlNode {
    return this.source;
  }

  render(ctx: RenderContext): string {
    return `${this.source.render(ctx)} as ${ctx.quote(this.alias)}`;
  }
}

/** Strips `.as(...)` for clauses that cannot contain an alias. */
export function unwrapAlias(expression: SqlNode): SqlNode {
  return expression instanceof AliasedExpression ? expression.inner : expression;
}

/** A named, typed column that can be expanded from `table.star`. */
export interface ColumnRef extends SqlExpression<unknown> {
  readonly name: string;
  readonly key: string;
  readonly table: TableSource;
}

/** Renders `<table>.*` and expands to the table's row type when selected. */
export class StarSelector<Row> {
  declare readonly __starType?: Row;

  constructor(
    readonly table: TableSource,
    private readonly getColumns: () => readonly ColumnRef[] = () => [],
  ) {}

  /** The columns this star expands to. */
  columns(): readonly ColumnRef[] {
    return this.getColumns();
  }

  render(ctx: RenderContext): string {
    return `${this.table.qualifiedName(ctx)}.*`;
  }
}

/** Returns true when a node is a named column. */
export function isColumn(node: SqlNode): node is ColumnRef {
  const candidate = node as Partial<ColumnRef>;
  return (
    node instanceof SqlExpression &&
    typeof candidate.name === "string" &&
    typeof candidate.key === "string" &&
    candidate.table !== undefined
  );
}

/** An expression built from a render callback. */
export class CallbackExpression<T> extends SqlExpression<T> {
  constructor(private readonly renderFn: (ctx: RenderContext) => string) {
    super();
  }

  render(ctx: RenderContext): string {
    return this.renderFn(ctx);
  }
}

/** A boolean SQL expression usable in `WHERE`/`HAVING`/`ON`. */
export class SqlCondition extends CallbackExpression<boolean> {}

/** Literal SQL text that is emitted verbatim. */
export class SqlText implements SqlNode {
  constructor(private readonly text: string) {}

  render(): string {
    return this.text;
  }
}

/** A value that is bound as a parameter. */
export class BoundValue implements SqlNode {
  constructor(private readonly value: unknown) {}

  render(ctx: RenderContext): string {
    return ctx.bind(this.value);
  }
}

export function isSqlNode(value: unknown): value is SqlNode {
  return (
    typeof value === "object" &&
    value !== null &&
    "render" in value &&
    typeof (value as { render?: unknown }).render === "function"
  );
}

/** Renders an expression as SQL, binds a plain value, or wraps a subquery. */
export function renderValue(ctx: RenderContext, value: unknown, name?: string): string {
  if (value instanceof SqlExpression) {
    return value.render(ctx);
  }
  if (isSqlNode(value)) {
    return `(${value.render(ctx)})`;
  }
  return ctx.bind(value, name);
}

export function comparison(left: SqlNode, operator: string, right: unknown): SqlCondition {
  const name = parameterName(left);
  return new SqlCondition(
    (ctx) => `${left.render(ctx)} ${operator} ${renderValue(ctx, right, name)}`,
  );
}

export function isNullComparison(left: SqlNode, negate: boolean): SqlCondition {
  return new SqlCondition((ctx) => `${left.render(ctx)} is ${negate ? "not " : ""}null`);
}

export function betweenComparison(left: SqlNode, lower: unknown, upper: unknown): SqlCondition {
  const name = parameterName(left);
  return new SqlCondition(
    (ctx) =>
      `${left.render(ctx)} between ${renderValue(ctx, lower, name)} and ${renderValue(
        ctx,
        upper,
        name,
      )}`,
  );
}

function parameterName(node: SqlNode): string | undefined {
  return node instanceof SqlExpression ? node.parameterName() : undefined;
}

export function inComparison<T>(
  left: SqlNode,
  values: readonly T[] | SqlNode,
  negate = false,
): SqlCondition {
  if (Array.isArray(values) && values.length === 0) {
    throw new SqlBuildError(`${negate ? "notIn" : "in"}() requires at least one value`);
  }

  const name = parameterName(left);
  return new SqlCondition((ctx) => {
    const keyword = negate ? "not in" : "in";
    const right = isSqlNode(values)
      ? values.render(ctx)
      : values.map((value) => ctx.bind(value, name)).join(", ");
    return `${left.render(ctx)} ${keyword} (${right})`;
  });
}
