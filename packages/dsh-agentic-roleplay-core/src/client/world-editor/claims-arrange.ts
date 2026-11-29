import type { EditorClaim } from '../../shared/claims.ts'

/** Which claims the panel shows: those to look at (proposed, with evidence), proposed ones with no evidence yet, the settled ones, or all. */
export const CLAIM_FILTERS = ['review', 'bare', 'settled', 'all'] as const
export type ClaimFilter = (typeof CLAIM_FILTERS)[number]

/** A proposed claim that events themselves show true or false: the one kind worth settling in bulk, because what they show is not in doubt. */
export const isDecisive = (claim: EditorClaim): boolean => claim.status === 'proposed' && claim.links.length > 0 && (claim.verdict === 'true' || claim.verdict === 'false')

const WEIGHT: Record<string, number> = { true: 0, false: 0, disputed: 1, likely: 2, unlikely: 2, mixed: 3, open: 3, unresolved: 4 }

export function inFilter(claim: EditorClaim, filter: ClaimFilter): boolean {
  switch (filter) {
    case 'review': return claim.status === 'proposed' && claim.links.length > 0
    case 'bare': return claim.status === 'proposed' && claim.links.length === 0
    case 'settled': return claim.status === 'confirmed'
    case 'all': return true
  }
}

/** The claims in a filter, the ones the evidence settles first, then those it leans on, the unsettled last, the latest first among equals. */
export function arrange(claims: readonly EditorClaim[], filter: ClaimFilter): EditorClaim[] {
  return claims.filter(claim => inFilter(claim, filter)).sort((a, b) => (WEIGHT[a.verdict] ?? 5) - (WEIGHT[b.verdict] ?? 5) || b.id - a.id)
}

/** The filter to open with: what needs a look when something does, else the bare ones, else the settled. */
export function firstFilter(claims: readonly EditorClaim[]): ClaimFilter {
  return CLAIM_FILTERS.find(filter => filter !== 'all' && claims.some(claim => inFilter(claim, filter))) ?? 'all'
}
