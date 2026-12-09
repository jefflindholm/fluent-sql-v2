export interface Dialect {
  readonly name: string;
  quoteIdentifier(identifier: string): string;
  placeholder(name: string): string;
}

export const postgres: Dialect = {
  name: "postgres",
  quoteIdentifier(identifier) {
    return `"${identifier.replace(/"/g, '""')}"`;
  },
  placeholder(name) {
    return `:${name}`;
  },
};
