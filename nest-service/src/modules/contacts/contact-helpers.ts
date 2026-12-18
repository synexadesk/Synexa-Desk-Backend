import { Tx } from '../../database/database.service';

/**
 * "sara@noorboutique.pk" → the id of the company whose domain is noorboutique.pk (Contacts → Companies).
 * Used when a contact is created, imported or writes for the first time. No match → null.
 */
export async function companyIdForEmail(tx: Tx, email?: string | null) {
  const domain = email?.split('@')[1]?.trim().toLowerCase();
  if (!domain) return null;
  const company = await tx.companies.findFirst({ where: { domain }, select: { id: true } });
  return company?.id ?? null;
}
