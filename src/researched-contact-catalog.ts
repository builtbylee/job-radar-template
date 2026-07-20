export interface ResearchedContact {
  readonly contactName: string;
  readonly contactTitle: string;
  readonly contactEmail?: string;
  readonly contactEmailStatus?: "unverified" | "valid" | "user_verified";
}

export const RESEARCHED_CONTACTS: Readonly<Record<string, ResearchedContact>> = {};
