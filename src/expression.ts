import type { Dialect } from "./dialect";
import { SqlBuildError } from "./errors";

/** Collects bound parameters while rendering a statement. */
export class RenderContext {
  readonly params: unknown[] = [];
  readonly dialect: Dialect;

  constructor(dialect: Dialect) {
    this.dialect = dialect;
  }

  bind(value: unknown): string {
    this.params.push(value);
    return this.dialect.placeholder(this.params.length);
  }

  quote(identifier: string): string {
    return this.dialect.quoteIdentifier(identifier);
  }
}

/** Anything that can render itself to SQL. */
export interface SqlNode {
  render(ctx: RenderContext): string;
}

/** A table-like source usable in `FROM` and joins. */
export interface TableSource {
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

export class AliasedExpression<T, A extends string> extends SqlExpression<T, A> {
  constructor(
    private readonly source: SqlNode,
    readonly alias: A,
  ) {
    super();
  }

  render(ctx: RenderContext): string {
    return `${this.source.render(ctx)} as ${ctx.quote(this.alias)}`;
  }
}

/** Renders `<table>.*` and expands to the table's row type when selected. */
export class StarSelector<Row> {
  declare readonly __starType?: Row;

  constructor(private readonly table: TableSource) {}

  render(ctx: RenderContext): string {
    return `${this.table.qualifiedName(ctx)}.*`;
  }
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

/** Renders an expression as SQL, or binds a plain value as a parameter. */
export function renderValue(ctx: RenderContext, value: unknown): string {
  return value instanceof SqlExpression ? value.render(ctx) : ctx.bind(value);
}

export function comparison(left: SqlNode, operator: string, right: unknown): SqlCondition {
  return new SqlCondition((ctx) => `${left.render(ctx)} ${operator} ${renderValue(ctx, right)}`);
}

export function isNullComparison(left: SqlNode, negate: boolean): SqlCondition {
  return new SqlCondition((ctx) => `${left.render(ctx)} is ${negate ? "not " : ""}null`);
}

export function betweenComparison(left: SqlNode, lower: unknown, upper: unknown): SqlCondition {
  return new SqlCondition(
    (ctx) => `${left.render(ctx)} between ${ctx.bind(lower)} and ${ctx.bind(upper)}`,
  );
}

export function inComparison<T>(
  left: SqlNode,
  values: readonly T[] | SqlNode,
  negate = false,
): SqlCondition {
  if (Array.isArray(values) && values.length === 0) {
    throw new SqlBuildError(`${negate ? "notIn" : "in"}() requires at least one value`);
  }

  return new SqlCondition((ctx) => {
    const keyword = negate ? "not in" : "in";
    const right = isSqlNode(values)
      ? values.render(ctx)
      : values.map((value) => ctx.bind(value)).join(", ");
    return `${left.render(ctx)} ${keyword} (${right})`;
  });
}
