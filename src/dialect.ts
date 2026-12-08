export interface Dialect {
  readonly name: string;
  quoteIdentifier(identifier: string): string;
  placeholder(index: number): string;
}

export const postgres: Dialect = {
  name: "postgres",
  quoteIdentifier(identifier) {
    return `"${identifier.replace(/"/g, '""')}"`;
  },
  placeholder(index) {
    return `$${index}`;
  },
};
