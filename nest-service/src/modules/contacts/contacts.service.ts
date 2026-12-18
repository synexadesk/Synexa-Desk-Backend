import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { StoreContext } from '../../common/decorators';
import { pageArgs, pageResult } from '../../common/pagination';
import { mustBeInStore } from '../../common/same-store';
import { DatabaseService, Tx } from '../../database/database.service';
import { RealtimeService } from '../realtime/realtime.service';
import { segmentWhere } from '../segments/segments.service';
import { companyIdForEmail } from './contact-helpers';
import { ticketScope } from '../tickets/ticket-scope';
import { AddNoteDto, ContactListQuery, CreateContactDto, ImportContactsDto, ImportRowDto, SetContactLabelsDto, UpdateContactDto } from './contacts.dto';
import { TicketEvents } from '../../common/ticket-events';

const LABELS = { select: { labels: { select: { id: true, title: true, color: true } } } } as const;

// Contacts (customers): list + filters, labels, private notes, merge, CSV import, "active now"
@Injectable()
export class ContactsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly realtime: RealtimeService,
    private readonly events: TicketEvents,
  ) {}

  list(store: StoreContext, q: ContactListQuery) {
    const where: Prisma.contactsWhereInput = {};
    if (q.search) {
      where.OR = [
        { name: { contains: q.search, mode: 'insensitive' } },
        { email: { contains: q.search, mode: 'insensitive' } },
        { phone: { contains: q.search } },
      ];
    }
    if (q.label) where.contact_labels = { some: { labels: { title: q.label } } };
    if (q.city) where.city = { equals: q.city, mode: 'insensitive' };
    if (q.company_id) where.company_id = q.company_id;

    return this.db.forTenant(store.tenantId, async (tx) => {
      if (q.segment_id) where.AND = [await segmentWhere(tx, q.segment_id)]; // Contacts → Segments
      const total = await tx.contacts.count({ where });
      const rows = await tx.contacts.findMany({
        where,
        include: { contact_labels: LABELS, companies: { select: { id: true, name: true } } },
        orderBy: { last_activity_at: 'desc' },
        ...pageArgs(q),
      });
      return pageResult(rows, total, q);
    });
  }

  // Everything the contact page shows: company, labels, notes and recent tickets
  get(store: StoreContext, id: string) {
    return this.db.forTenant(store.tenantId, (tx) =>
      tx.contacts.findUniqueOrThrow({
        where: { id },
        include: {
          companies: true,
          contact_labels: LABELS,
          contact_notes: {
            orderBy: { created_at: 'desc' },
            include: { tenant_members: { select: { id: true, users: { select: { name: true } } } } }, // author
          },
          tickets: {
            where: ticketScope(store) ?? undefined, // only the tickets this person may see (their inboxes, their custom role)
            select: { id: true, number: true, subject: true, status: true, created_at: true },
            orderBy: { created_at: 'desc' },
            take: 20,
          },
        },
      }),
    );
  }

  async create(store: StoreContext, dto: CreateContactDto) {
    const contact = await this.db.forTenant(store.tenantId, async (tx) => {
      await this.checkCompany(tx, dto.company_id);
      // A work email joins its company by itself (Contacts → Companies, by domain)
      const company_id = dto.company_id ?? (await companyIdForEmail(tx, dto.email));
      return tx.contacts.create({ data: { ...dto, company_id, tenant_id: store.tenantId } });
    });
    await this.events.contactCreated(store.tenantId, contact.id); // webhooks
    return contact;
  }

  update(store: StoreContext, id: string, dto: UpdateContactDto) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      await this.checkCompany(tx, dto.company_id);
      return tx.contacts.update({ where: { id }, data: dto });
    });
  }

  async remove(store: StoreContext, id: string) {
    await this.db.forTenant(store.tenantId, (tx) => tx.contacts.delete({ where: { id } }));
    return { ok: true };
  }

  // Replace the contact's labels with the given list
  setLabels(store: StoreContext, id: string, dto: SetContactLabelsDto) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      await tx.contacts.findUniqueOrThrow({ where: { id } });
      await mustBeInStore('label', dto.label_ids, (ids) => tx.labels.count({ where: { id: { in: ids } } }));

      await tx.contact_labels.deleteMany({ where: { contact_id: id } });
      await tx.contact_labels.createMany({
        data: dto.label_ids.map((label_id) => ({ tenant_id: store.tenantId, contact_id: id, label_id })),
        skipDuplicates: true,
      });
      return tx.contact_labels.findMany({ where: { contact_id: id }, ...LABELS });
    });
  }

  addNote(store: StoreContext, id: string, dto: AddNoteDto) {
    return this.db.forTenant(store.tenantId, async (tx) => {
      await tx.contacts.findUniqueOrThrow({ where: { id } });
      return tx.contact_notes.create({
        data: { tenant_id: store.tenantId, contact_id: id, author_member_id: store.memberId, body: dto.body },
      });
    });
  }

  // Only the person who wrote the note (or an administrator) can delete it
  async removeNote(store: StoreContext, id: string, noteId: string) {
    await this.db.forTenant(store.tenantId, async (tx) => {
      const note = await tx.contact_notes.findFirstOrThrow({ where: { id: noteId, contact_id: id } });
      if (note.author_member_id !== store.memberId && store.role !== 'administrator') {
        throw new ForbiddenException('You can only delete your own notes');
      }
      await tx.contact_notes.delete({ where: { id: noteId } });
    });
    return { ok: true };
  }

  /** Contacts → Active now: customers with the website chat open at this moment */
  active(store: StoreContext) {
    const online = this.realtime.onlineVisitors();
    return this.db.forTenant(store.tenantId, (tx) =>
      tx.contacts.findMany({
        where: { contact_identities: { some: { id: { in: online } } } },
        include: { contact_labels: LABELS, companies: { select: { id: true, name: true } } },
        orderBy: { last_activity_at: 'desc' },
      }),
    );
  }

  /**
   * Merge two contacts that are the same person: everything of `otherId` moves to `keepId`
   * (tickets, channels, notes, labels, orders…), empty fields are filled from it, then it is deleted.
   */
  merge(store: StoreContext, keepId: string, otherId: string) {
    if (keepId === otherId) throw new BadRequestException('Pick two different contacts');
    return this.db.forTenant(store.tenantId, async (tx) => {
      const keep = await tx.contacts.findUniqueOrThrow({ where: { id: keepId } });
      const other = await tx.contacts.findUniqueOrThrow({ where: { id: otherId } });
      const move = { where: { contact_id: otherId }, data: { contact_id: keepId } };

      await tx.tickets.updateMany(move);
      await tx.contact_identities.updateMany(move); // WhatsApp number, email, widget… now reach the kept contact
      await tx.contact_notes.updateMany(move);
      await tx.csat_responses.updateMany(move);
      await tx.calls.updateMany(move);
      await tx.messages.updateMany({ where: { sender_contact_id: otherId }, data: { sender_contact_id: keepId } });

      // These can't hold the same pair twice: copy what is missing (the rest goes away with the other contact)
      const labels = await tx.contact_labels.findMany({ where: { contact_id: otherId } });
      await tx.contact_labels.createMany({ data: labels.map((l) => ({ ...l, contact_id: keepId })), skipDuplicates: true });
      const campaigns = await tx.campaign_recipients.findMany({ where: { contact_id: otherId } });
      await tx.campaign_recipients.createMany({ data: campaigns.map(({ id: _id, ...r }) => ({ ...r, contact_id: keepId })), skipDuplicates: true });

      await tx.contacts.delete({ where: { id: otherId } });
      return tx.contacts.update({
        where: { id: keepId },
        data: {
          email: keep.email ?? other.email,
          phone: keep.phone ?? other.phone,
          city: keep.city ?? other.city,
          country: keep.country ?? other.country,
          company_id: keep.company_id ?? other.company_id,
          shopify_customer_id: keep.shopify_customer_id ?? other.shopify_customer_id,
          custom_attributes: { ...(other.custom_attributes as object), ...(keep.custom_attributes as object) }, // the kept values win
          total_spent: keep.total_spent.plus(other.total_spent),
          last_activity_at: keep.last_activity_at > other.last_activity_at ? keep.last_activity_at : other.last_activity_at,
        },
      });
    });
  }

  /**
   * CSV import (the browser reads the file and sends the rows).
   * A row needs a name, email or phone; a wrong email makes it invalid; an existing email or phone is skipped.
   */
  async importContacts(store: StoreContext, dto: ImportContactsDto) {
    const newIds: string[] = [];
    const result = await this.db.forTenant(store.tenantId, async (tx) => {
      const counts = { imported: 0, skipped: 0, invalid: 0 };
      for (const raw of dto.rows) {
        const row = cleanRow(raw);
        if (!row) {
          counts.invalid++;
          continue;
        }
        const exists = await tx.contacts.findFirst({
          where: { OR: [...(row.email ? [{ email: row.email }] : []), ...(row.phone ? [{ phone: row.phone }] : [])] },
          select: { id: true },
        });
        if (exists) {
          counts.skipped++;
          continue;
        }
        const contact = await tx.contacts.create({ data: { ...row, tenant_id: store.tenantId, company_id: await companyIdForEmail(tx, row.email) } });
        newIds.push(contact.id);
        counts.imported++;
      }
      return tx.data_imports.create({
        data: {
          tenant_id: store.tenantId,
          file_name: dto.file_name,
          status: 'completed',
          total_rows: dto.rows.length,
          imported_rows: counts.imported,
          skipped_rows: counts.skipped,
          invalid_rows: counts.invalid,
          created_by: store.memberId,
          finished_at: new Date(),
        },
      });
    });
    for (const id of newIds) await this.events.contactCreated(store.tenantId, id); // webhooks
    return result;
  }

  /** Settings → Data: the earlier imports, newest first */
  imports(store: StoreContext) {
    return this.db.forTenant(store.tenantId, (tx) => tx.data_imports.findMany({ orderBy: { created_at: 'desc' }, take: 50 }));
  }

  private checkCompany(tx: Tx, companyId?: string | null) {
    return mustBeInStore('company', [companyId], (ids) => tx.companies.count({ where: { id: { in: ids } } }));
  }
}

// A CSV row → the fields to save, or null when it can't be used (no name, email or phone; a wrong email)
function cleanRow(row: ImportRowDto) {
  const value = (text?: string) => text?.trim() || null;
  const email = value(row.email)?.toLowerCase() ?? null;
  const phone = value(row.phone);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return null;
  const name = value(row.name) ?? email ?? phone;
  if (!name) return null;
  return { name, email, phone, city: value(row.city), country: value(row.country) };
}
