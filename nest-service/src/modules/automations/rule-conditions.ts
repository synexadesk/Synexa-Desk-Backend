// Does an automation rule's "when" part fit this ticket (and message)?

export const CONDITION_ATTRIBUTES = ['message', 'subject', 'status', 'priority', 'channel', 'inbox', 'team', 'assignee', 'label'] as const;
export const OPERATORS = ['equal_to', 'not_equal_to', 'contains'] as const;

export interface Condition {
  attribute: (typeof CONDITION_ATTRIBUTES)[number];
  operator: (typeof OPERATORS)[number];
  value: string; // ids for inbox, team, assignee and label ("" = none)
}

export interface TicketFacts {
  subject: string;
  status: string;
  priority: string;
  inbox_id: string;
  team_id: string | null;
  assignee_member_id: string | null;
  inboxes: { channel_type: string };
  ticket_labels: { label_id: string }[];
}

// The ticket's value(s) for one attribute (a ticket can have many labels)
function valuesOf(attribute: Condition['attribute'], ticket: TicketFacts, message?: { content: string }): string[] {
  switch (attribute) {
    case 'message':
      return [message?.content ?? ''];
    case 'subject':
      return [ticket.subject];
    case 'status':
      return [ticket.status];
    case 'priority':
      return [ticket.priority];
    case 'channel':
      return [ticket.inboxes.channel_type];
    case 'inbox':
      return [ticket.inbox_id];
    case 'team':
      return [ticket.team_id ?? ''];
    case 'assignee':
      return [ticket.assignee_member_id ?? ''];
    case 'label':
      return ticket.ticket_labels.map((l) => l.label_id);
  }
}

/** One condition. Not case sensitive: "Refund" contains "refund". */
export function conditionFits(condition: Condition, ticket: TicketFacts, message?: { content: string }) {
  const values = valuesOf(condition.attribute, ticket, message).map((v) => v.toLowerCase());
  const wanted = condition.value.toLowerCase();
  if (condition.operator === 'contains') return values.some((v) => v.includes(wanted));
  const isEqual = values.includes(wanted);
  return condition.operator === 'equal_to' ? isEqual : !isEqual;
}

/** "all" = every condition must fit; "any" = one is enough. No conditions = always. */
export function ruleFits(rule: { match: string; conditions: Condition[] }, ticket: TicketFacts, message?: { content: string }) {
  if (rule.conditions.length === 0) return true;
  const fits = (c: Condition) => conditionFits(c, ticket, message);
  return rule.match === 'any' ? rule.conditions.some(fits) : rule.conditions.every(fits);
}
