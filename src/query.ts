import { comparison } from "./conditions";
import { postgres } from "./dialect";
import type { Dialect } from "./dialect";
import { SqlBuildError } from "./errors";
import { RenderContext } from "./expression";
import type { SqlExpression, SqlNode, TableSource } from "./expression";
import type { RowFromItems, SelectItem, SqlCol } from "./table";

type EmptyRow = Record<never, never>;

export type JoinKind = "inner" | "left" | "right" | "full" | "cross";

interface JoinClause {
  kind: JoinKind;
  table: TableSource;
  on?: SqlNode;
  using?: readonly string[];
}

interface OrderClause {
  expression: SqlNode;
  direction: "asc" | "desc";
  nulls?: "first" | "last";
}

interface QueryState {
  from: TableSource;
  selects: SelectItem[];
  joins: JoinClause[];
  wheres: SqlNode[];
  groups: SqlNode[];
  havings: SqlNode[];
  orders: OrderClause[];
  distinct: boolean;
  limit?: number;
  offset?: number;
}

/**
 * An immutable `SELECT` statement. Every builder method returns a new query.
 */
export class SqlQuery<Row = EmptyRow> implements SqlNode {
  private constructor(private readonly state: QueryState) {}

  static from(table: TableSource): SqlQuery<EmptyRow> {
    return new SqlQuery<EmptyRow>({
      from: table,
      selects: [],
      joins: [],
      wheres: [],
      groups: [],
      havings: [],
      orders: [],
      distinct: false,
    });
  }

  private clone<NextRow = Row>(patch: Partial<QueryState>): SqlQuery<NextRow> {
    return new SqlQuery<NextRow>({ ...this.state, ...patch });
  }

  private assertComplete(): void {
    const last = this.state.joins[this.state.joins.length - 1];
    if (last && !last.on && !last.using) {
      throw new SqlBuildError("join requires on() or using() before adding another clause");
    }
  }

  select<const Items extends readonly [SelectItem, ...SelectItem[]]>(
    ...items: Items
  ): SqlQuery<Row & RowFromItems<Items>> {
    this.assertComplete();
    return this.clone<Row & RowFromItems<Items>>({
      selects: [...this.state.selects, ...items],
    });
  }

  where(condition: SqlNode): SqlQuery<Row> {
    this.assertComplete();
    return this.clone({ wheres: [...this.state.wheres, condition] });
  }

  innerJoin(table: TableSource): SqlQuery<Row> {
    return this.addJoin("inner", table);
  }

  leftJoin(table: TableSource): SqlQuery<Row> {
    return this.addJoin("left", table);
  }

  rightJoin(table: TableSource): SqlQuery<Row> {
    return this.addJoin("right", table);
  }

  fullJoin(table: TableSource): SqlQuery<Row> {
    return this.addJoin("full", table);
  }

  crossJoin(table: TableSource): SqlQuery<Row> {
    return this.addJoin("cross", table);
  }

  private addJoin(kind: JoinKind, table: TableSource): SqlQuery<Row> {
    this.assertComplete();
    return this.clone({ joins: [...this.state.joins, { kind, table }] });
  }

  on(left: SqlExpression<unknown>, right: SqlExpression<unknown>): SqlQuery<Row> {
    const joins = [...this.state.joins];
    const last = joins[joins.length - 1];
    if (!last) {
      throw new SqlBuildError("on() must follow a join");
    }
    if (last.on || last.using) {
      throw new SqlBuildError("join already has an on() or using() condition");
    }
    joins[joins.length - 1] = { ...last, on: comparison(left, "=", right) };
    return this.clone({ joins });
  }

  using(...columns: ReadonlyArray<string | SqlCol<unknown, string>>): SqlQuery<Row> {
    const joins = [...this.state.joins];
    const last = joins[joins.length - 1];
    if (!last) {
      throw new SqlBuildError("using() must follow a join");
    }
    if (last.on || last.using) {
      throw new SqlBuildError("join already has an on() or using() condition");
    }
    const names = columns.map((column) => (typeof column === "string" ? column : column.name));
    joins[joins.length - 1] = { ...last, using: names };
    return this.clone({ joins });
  }

  groupBy(...expressions: SqlExpression<unknown>[]): SqlQuery<Row> {
    this.assertComplete();
    return this.clone({ groups: [...this.state.groups, ...expressions] });
  }

  having(condition: SqlNode): SqlQuery<Row> {
    this.assertComplete();
    return this.clone({ havings: [...this.state.havings, condition] });
  }

  orderBy(
    expression: SqlExpression<unknown>,
    direction: "asc" | "desc" = "asc",
    nulls?: "first" | "last",
  ): SqlQuery<Row> {
    this.assertComplete();
    return this.clone({
      orders: [...this.state.orders, { expression, direction, nulls }],
    });
  }

  limit(count: number): SqlQuery<Row> {
    assertNonNegative("limit", count);
    this.assertComplete();
    return this.clone({ limit: count });
  }

  offset(count: number): SqlQuery<Row> {
    assertNonNegative("offset", count);
    this.assertComplete();
    return this.clone({ offset: count });
  }

  distinct(): SqlQuery<Row> {
    this.assertComplete();
    return this.clone({ distinct: true });
  }

  /** Uses this query as a table source, e.g. in `FROM` or a join. */
  as(alias: string): SubquerySource {
    return new SubquerySource(this, alias);
  }

  render(ctx: RenderContext): string {
    this.assertComplete();

    const parts: string[] = [];
    const selections =
      this.state.selects.length > 0
        ? this.state.selects.map((item) => item.render(ctx)).join(", ")
        : "*";

    parts.push(`select ${this.state.distinct ? "distinct " : ""}${selections}`);
    parts.push(`from ${this.state.from.renderSource(ctx)}`);

    for (const join of this.state.joins) {
      parts.push(renderJoin(ctx, join));
    }

    if (this.state.wheres.length > 0) {
      parts.push(`where ${renderAll(ctx, this.state.wheres, " and ")}`);
    }
    if (this.state.groups.length > 0) {
      parts.push(`group by ${renderAll(ctx, this.state.groups, ", ")}`);
    }
    if (this.state.havings.length > 0) {
      parts.push(`having ${renderAll(ctx, this.state.havings, " and ")}`);
    }
    if (this.state.orders.length > 0) {
      parts.push(
        `order by ${this.state.orders
          .map((order) => {
            const suffix = order.nulls ? ` nulls ${order.nulls}` : "";
            return `${order.expression.render(ctx)} ${order.direction}${suffix}`;
          })
          .join(", ")}`,
      );
    }
    if (this.state.limit !== undefined) {
      parts.push(`limit ${this.state.limit}`);
    }
    if (this.state.offset !== undefined) {
      parts.push(`offset ${this.state.offset}`);
    }

    return parts.join(" ");
  }

  toSql(dialect: Dialect = postgres): { sql: string; params: unknown[] } {
    const ctx = new RenderContext(dialect);
    const sql = this.render(ctx);
    return { sql, params: ctx.params };
  }
}

/** A subquery exposed as a table source. */
export class SubquerySource implements TableSource {
  constructor(
    private readonly query: SqlQuery<unknown>,
    readonly alias: string,
  ) {}

  qualifiedName(ctx: RenderContext): string {
    return ctx.quote(this.alias);
  }

  renderSource(ctx: RenderContext): string {
    return `(${this.query.render(ctx)}) as ${ctx.quote(this.alias)}`;
  }
}

function renderJoin(ctx: RenderContext, join: JoinClause): string {
  const head = `${join.kind} join ${join.table.renderSource(ctx)}`;
  if (join.on) {
    return `${head} on ${join.on.render(ctx)}`;
  }
  if (join.using) {
    return `${head} using (${join.using.map((name) => ctx.quote(name)).join(", ")})`;
  }
  throw new SqlBuildError(`${join.kind} join requires an on() or using() condition`);
}

function renderAll(ctx: RenderContext, nodes: readonly SqlNode[], separator: string): string {
  return nodes.map((node) => node.render(ctx)).join(separator);
}

function assertNonNegative(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new SqlBuildError(`${name} must be a non-negative integer`);
  }
}
