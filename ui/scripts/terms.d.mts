export interface Term { term: string; in: string; old?: string[]; except?: string[]; [code: string]: unknown }
export function termFaults(terms: Term[], code: string, strings: Record<string, string>): string[]
export function oldNames(terms: Term[], texts: Iterable<string>): string[]
