import './common/bigint-json';
import { Module, ValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { env } from './config/env';
import { DatabaseModule } from './database/database.module';
import { AccessModule } from './common/access.service';
import { MailModule } from './modules/mail/mail.service';
import { AuthGuard } from './common/auth.guard';
import { DatabaseErrorFilter } from './common/database-error.filter';

import { HealthModule } from './modules/health/health.module';
import { AuthModule } from './modules/auth/auth.module';
import { AccountModule } from './modules/account/account.module';
import { AgentsModule } from './modules/agents/agents.module';
import { TeamsModule } from './modules/teams/teams.module';
import { InboxesModule } from './modules/inboxes/inboxes.module';
import { LabelsModule } from './modules/labels/labels.module';
import { CannedResponsesModule } from './modules/canned-responses/canned-responses.module';
import { ContactsModule } from './modules/contacts/contacts.module';
import { TicketsModule } from './modules/tickets/tickets.module';
import { RealtimeModule } from './modules/realtime/realtime.module';
import { WebhooksModule } from './modules/webhooks/webhooks.module';
import { WidgetModule } from './modules/widget/widget.module';
import { ShopifyModule } from './modules/shopify/shopify.module';
import { SuperAdminModule } from './modules/super-admin/super-admin.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { ProfileModule } from './modules/profile/profile.module';
import { SlaModule } from './modules/sla/sla.module';
import { CsatModule } from './modules/csat/csat.module';
import { TimersModule } from './modules/timers/timers.module';
import { TicketEventsModule } from './common/ticket-events';
import { CustomAttributesModule } from './modules/custom-attributes/custom-attributes.module';
import { AutomationsModule } from './modules/automations/automations.module';
import { MacrosModule } from './modules/macros/macros.module';
import { CustomRolesModule } from './modules/custom-roles/custom-roles.module';
import { AssignmentPoliciesModule } from './modules/assignment-policies/assignment-policies.module';
import { AuditLogsModule } from './modules/audit-logs/audit-logs.module';
import { TemplatesModule } from './modules/templates/templates.module';
import { CompaniesModule } from './modules/companies/companies.module';
import { SegmentsModule } from './modules/segments/segments.module';
import { ReportsModule } from './modules/reports/reports.module';
import { CommentsModule } from './modules/comments/comments.module';
import { PlatformConfigModule } from './common/platform-config';
import { FileStorageModule } from './common/file-storage';
import { FilesModule } from './modules/files/files.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { InternalAiModule } from './modules/internal-ai/internal-ai.module';
import { AiActionsModule } from './modules/ai-actions/ai-actions.module';
import { CaptainModule } from './modules/captain/captain.module';
import { CaptainAssistantsModule } from './modules/captain-assistants/captain-assistants.module';
import { CaptainToolsModule } from './modules/captain-tools/captain-tools.module';
import { CaptainKnowledgeModule } from './modules/captain-knowledge/captain-knowledge.module';

@Module({
  imports: [
    DatabaseModule,
    AccessModule,
    MailModule, // OmniDesk's own emails (SMTP)
    PlatformConfigModule, // app keys: Super Admin → Settings first, then .env
    FileStorageModule, // attachments on disk (UPLOAD_DIR)
    NotificationsModule, // My Inbox (used by tickets, messages and channels)
    TicketEventsModule, // "something happened to a ticket" → automations
    SlaModule, // SLA policies + each ticket's clock (used by tickets, messages and channels)
    JwtModule.register({ global: true, secret: env.jwtSecret, signOptions: { expiresIn: `${env.accessTokenMinutes}m` } }),

    // One module per area of the app (each has: module, controller = URLs, service = logic, dto = input rules)
    HealthModule,
    AuthModule,
    AccountModule,
    AgentsModule,
    TeamsModule,
    InboxesModule,
    LabelsModule,
    CannedResponsesModule,
    ContactsModule,
    TicketsModule,

    // Channels: live updates, provider webhooks, the website widget, Shopify
    RealtimeModule,
    WebhooksModule,
    WidgetModule,
    ShopifyModule,

    // The whole installation (super admins only)
    SuperAdminModule,
    ProfileModule,
    CsatModule,
    TimersModule,
    CustomAttributesModule,
    AutomationsModule,
    MacrosModule,
    CustomRolesModule,
    AssignmentPoliciesModule,
    AuditLogsModule, // writes admins' settings changes down (an interceptor)
    TemplatesModule,
    CompaniesModule,
    SegmentsModule,
    ReportsModule,
    CommentsModule,
    FilesModule,
    IntegrationsModule, // Settings → Integrations: webhooks + dashboard apps
    InternalAiModule, // Internal routes called by the Python AI service (x-service-token)
    AiActionsModule,
    CaptainModule, // Listens to customer messages, calls AI service, handles reply/draft/handoff/resolve
    CaptainAssistantsModule, // Captain assistants, rules, scenarios, inbox links
    CaptainToolsModule, // Captain custom HTTP tools + test connection
    CaptainKnowledgeModule, // Captain FAQs + knowledge documents
  ],
  providers: [
    // Checks the login + store on every request (see common/auth.guard.ts)
    { provide: APP_GUARD, useClass: AuthGuard },
    // Turns database errors into clear answers (409, 404, 400…)
    { provide: APP_FILTER, useClass: DatabaseErrorFilter },
    // Checks every request body against its DTO; unknown fields are refused
    { provide: APP_PIPE, useValue: new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }) },
  ],
})
export class AppModule {}
