export interface PaginationClause {
  /** Extra `ORDER BY` required by the dialect, if any. */
  orderBy?: string;
  /** Dialect-specific pagination clause. */
  clause?: string;
}

export interface Dialect {
  readonly name: string;
  quoteIdentifier(identifier: string): string;
  placeholder(name: string): string;
  /** Optional case-insensitive LIKE renderer; defaults to `ilike`. */
  ilike?(left: string, right: string): string;
  /** Whether `DISTINCT ON` is supported. Defaults to true. */
  readonly supportsDistinctOn?: boolean;
  /** Whether `NULLS FIRST` / `NULLS LAST` are supported. Defaults to true. */
  readonly supportsNullsOrdering?: boolean;
  /** Whether `FULL JOIN` is supported. Defaults to true. */
  readonly supportsFullJoin?: boolean;
  /** Optional dialect-specific `LIMIT` / `OFFSET` rendering. */
  pagination?(
    limit: number | undefined,
    offset: number | undefined,
    hasOrderBy: boolean,
  ): PaginationClause | undefined;
}

export const postgres: Dialect = {
  name: "postgres",
  quoteIdentifier(identifier) {
    return `"${identifier.replace(/"/g, '""')}"`;
  },
  placeholder(name) {
    return `:${name}`;
  },
  ilike(left, right) {
    return `${left} ilike ${right}`;
  },
  supportsDistinctOn: true,
};

export const sqlite: Dialect = {
  name: "sqlite",
  quoteIdentifier(identifier) {
    return `"${identifier.replace(/"/g, '""')}"`;
  },
  placeholder(name) {
    return `:${name}`;
  },
  ilike(left, right) {
    return `${left} like ${right}`;
  },
  supportsDistinctOn: false,
};

/** Alias for the SQLite dialect. */
export const sqlite3: Dialect = sqlite;

export const mysql: Dialect = {
  name: "mysql",
  quoteIdentifier(identifier) {
    return `\`${identifier.replace(/`/g, "``")}\``;
  },
  placeholder(name) {
    return `:${name}`;
  },
  ilike(left, right) {
    return `${left} like ${right}`;
  },
  supportsDistinctOn: false,
  supportsNullsOrdering: false,
  supportsFullJoin: false,
};

export const mssql: Dialect = {
  name: "mssql",
  quoteIdentifier(identifier) {
    return `[${identifier.replace(/]/g, "]]")}]`;
  },
  placeholder(name) {
    return `@${name}`;
  },
  ilike(left, right) {
    return `${left} like ${right}`;
  },
  supportsDistinctOn: false,
  supportsNullsOrdering: false,
  pagination(limit, offset, hasOrderBy) {
    if (limit === undefined && offset === undefined) {
      return undefined;
    }

    const parts: string[] = [];
    const orderBy = hasOrderBy ? undefined : "order by (select null)";
    if (offset !== undefined) {
      parts.push(`offset ${offset} rows`);
    } else {
      parts.push("offset 0 rows");
    }
    if (limit !== undefined) {
      parts.push(`fetch next ${limit} rows only`);
    }

    return { orderBy, clause: parts.join(" ") };
  },
};

/** Alias for the Microsoft SQL Server dialect. */
export const sqlserver: Dialect = mssql;

/** Alias for the Microsoft SQL Server dialect. */
export const sqlServer: Dialect = mssql;
