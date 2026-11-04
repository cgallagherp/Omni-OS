-- Omni OS v2 — operating model.
-- Generated from Omni OS v1's operating-system migrations (core schema, security, quarterly reset,
-- v4 operating system) with tenancy removed: no company_id, no row-level security policies, no
-- Omni roles, memberships, investment cases or notes; every composite (company_id, x) foreign
-- key became a plain foreign key; user references point at this instance's own users table.
-- Extended below for the autonomous engine (milestone ownership and dependencies, metric
-- calculation keys, links from actions to agent cases).
set search_path = os, public;


SET statement_timeout = 0;
CREATE TYPE action_status AS ENUM (
    'open',
    'done',
    'cancelled'
);
CREATE TYPE gap_status AS ENUM (
    'open',
    'in_progress',
    'closed'
);
CREATE TYPE issue_priority AS ENUM (
    'critical',
    'high',
    'medium',
    'low'
);
CREATE TYPE issue_status AS ENUM (
    'open',
    'in_discussion',
    'resolved'
);
CREATE TYPE listening_kind AS ENUM (
    'employee',
    'customer'
);
CREATE TYPE meeting_status AS ENUM (
    'scheduled',
    'in_progress',
    'completed'
);
CREATE TYPE meeting_type AS ENUM (
    'weekly',
    'monthly',
    'quarterly',
    'annual',
    'board_monthly',
    'board_quarterly'
);
CREATE TYPE metric_category AS ENUM (
    'financial',
    'commercial',
    'operational',
    'customer',
    'people'
);
CREATE TYPE metric_direction AS ENUM (
    'higher_is_better',
    'lower_is_better',
    'range'
);
CREATE TYPE metric_frequency AS ENUM (
    'weekly',
    'monthly'
);
CREATE TYPE metric_unit AS ENUM (
    'currency',
    'percent',
    'number',
    'days',
    'ratio',
    'score'
);
CREATE TYPE org_action_type AS ENUM (
    'critical_role',
    'hire',
    'structure',
    'capability'
);
CREATE TYPE priority_outcome AS ENUM (
    'achieved',
    'partly_achieved',
    'missed',
    'stopped'
);
CREATE TYPE quarter_status AS ENUM (
    'planning',
    'active',
    'closed'
);
CREATE TYPE rag_status AS ENUM (
    'on_track',
    'at_risk',
    'off_track',
    'done',
    'missed',
    'not_started'
);
CREATE TYPE report_kind AS ENUM (
    'flash',
    'monthly_board',
    'quarterly_board'
);
CREATE TABLE actions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title text NOT NULL,
    description text,
    owner_id uuid NOT NULL,
    due_date date,
    status action_status DEFAULT 'open'::action_status NOT NULL,
    quarterly_priority_id uuid,
    issue_id uuid,
    decision_id uuid,
    meeting_id uuid,
    completed_at timestamp with time zone,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    metric_id uuid,
    listening_round_id uuid
);
CREATE TABLE annual_goals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    winning_move_id uuid NOT NULL,
    fiscal_year integer NOT NULL,
    title text NOT NULL,
    description text,
    measurable_outcome text,
    unit metric_unit,
    baseline_value numeric,
    target_value numeric,
    current_value numeric,
    owner_id uuid NOT NULL,
    status rag_status DEFAULT 'on_track'::rag_status NOT NULL,
    progress integer DEFAULT 0 NOT NULL,
    start_date date,
    due_date date,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT annual_goals_progress_check CHECK (((progress >= 0) AND (progress <= 100)))
);
CREATE TABLE board_reports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind report_kind NOT NULL,
    period_start date NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    content jsonb DEFAULT '{}'::jsonb NOT NULL,
    snapshot jsonb,
    published_at timestamp with time zone,
    published_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT board_reports_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'published'::text])))
);
CREATE TABLE comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    entity_type text NOT NULL,
    entity_id uuid NOT NULL,
    kind text DEFAULT 'comment'::text NOT NULL,
    body text NOT NULL,
    author_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT comments_body_check CHECK (((length(body) >= 1) AND (length(body) <= 5000))),
    CONSTRAINT comments_entity_type_check CHECK ((entity_type = ANY (ARRAY['winning_move'::text, 'annual_goal'::text, 'quarterly_priority'::text, 'action'::text, 'issue'::text, 'decision'::text, 'metric'::text, 'meeting'::text, 'north_star'::text]))),
    CONSTRAINT comments_kind_check CHECK ((kind = ANY (ARRAY['comment'::text, 'update'::text])))
);
CREATE TABLE companies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slug text NOT NULL,
    name text NOT NULL,
    legal_name text,
    sector text,
    description text,
    headquarters text,
    brand_color text DEFAULT '#3F3F46'::text NOT NULL,
    currency text DEFAULT 'GBP'::text NOT NULL,
    fiscal_year_start_month integer DEFAULT 1 NOT NULL,
    acquired_on date,
    is_demo boolean DEFAULT false NOT NULL,
    settings jsonb DEFAULT '{"max_winning_moves": 5}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT companies_fiscal_year_start_month_check CHECK (((fiscal_year_start_month >= 1) AND (fiscal_year_start_month <= 12))),
    CONSTRAINT companies_slug_check CHECK ((slug ~ '^[a-z0-9-]{2,48}$'::text))
);
CREATE TABLE company_branding (
    primary_color text,
    secondary_color text,
    accent_color text,
    logo_data text,
    logo_mime text,
    logo_width integer,
    logo_height integer,
    logo_updated_at timestamp with time zone,
    updated_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT company_branding_accent_color_check CHECK ((accent_color ~ '^#[0-9A-Fa-f]{6}$'::text)),
    CONSTRAINT company_branding_check CHECK (((logo_data IS NULL) = (logo_mime IS NULL))),
    CONSTRAINT company_branding_logo_data_check CHECK (((logo_data IS NULL) OR (length(logo_data) <= 1500000))),
    CONSTRAINT company_branding_logo_mime_check CHECK (((logo_mime IS NULL) OR (logo_mime = ANY (ARRAY['image/png'::text, 'image/jpeg'::text, 'image/webp'::text])))),
    CONSTRAINT company_branding_primary_color_check CHECK ((primary_color ~ '^#[0-9A-Fa-f]{6}$'::text)),
    CONSTRAINT company_branding_secondary_color_check CHECK ((secondary_color ~ '^#[0-9A-Fa-f]{6}$'::text))
);
CREATE TABLE crew_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid,
    full_name text NOT NULL,
    title text NOT NULL,
    email text,
    seat text,
    responsibilities text[] DEFAULT '{}'::text[] NOT NULL,
    reports_to uuid,
    is_leadership boolean DEFAULT true NOT NULL,
    is_open_seat boolean DEFAULT false NOT NULL,
    avatar_color text,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE decisions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title text NOT NULL,
    rationale text,
    decided_on date DEFAULT CURRENT_DATE NOT NULL,
    owner_id uuid NOT NULL,
    issue_id uuid,
    meeting_id uuid,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE dependencies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    from_type text NOT NULL,
    from_id uuid NOT NULL,
    to_type text NOT NULL,
    to_id uuid NOT NULL,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT dependencies_from_type_check CHECK ((from_type = ANY (ARRAY['winning_move'::text, 'annual_goal'::text, 'quarterly_priority'::text, 'action'::text]))),
    CONSTRAINT dependencies_to_type_check CHECK ((to_type = ANY (ARRAY['winning_move'::text, 'annual_goal'::text, 'quarterly_priority'::text, 'action'::text])))
);
CREATE TABLE email_outbox (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind text NOT NULL,
    subject text NOT NULL,
    html text NOT NULL,
    recipients jsonb DEFAULT '[]'::jsonb NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    error text,
    ref_id uuid,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    sent_at timestamp with time zone,
    CONSTRAINT email_outbox_kind_check CHECK ((kind = ANY (ARRAY['weekly_scorecard'::text, 'company_update'::text]))),
    CONSTRAINT email_outbox_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'sent'::text, 'failed'::text, 'not_configured'::text])))
);
CREATE TABLE governance_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title text NOT NULL,
    requirement text,
    owner_label text,
    cadence_label text,
    cadence_months integer,
    next_due date,
    last_completed_on date,
    notes text,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT governance_items_cadence_months_check CHECK (((cadence_months >= 1) AND (cadence_months <= 24)))
);
CREATE TABLE issues (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title text NOT NULL,
    description text,
    priority issue_priority DEFAULT 'medium'::issue_priority NOT NULL,
    status issue_status DEFAULT 'open'::issue_status NOT NULL,
    owner_id uuid NOT NULL,
    raised_by_id uuid,
    metric_id uuid,
    quarterly_priority_id uuid,
    annual_goal_id uuid,
    raised_in_meeting_id uuid,
    resolved_in_meeting_id uuid,
    escalated boolean DEFAULT false NOT NULL,
    resolution text,
    resolved_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE listening_rounds (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind listening_kind NOT NULL,
    held_on date NOT NULL,
    method text,
    responses integer,
    engagement numeric,
    enps numeric,
    leadership_confidence numeric,
    strategy_confidence numeric,
    clarity_accountability numeric,
    nps numeric,
    satisfaction numeric,
    retention numeric,
    churn numeric,
    themes jsonb DEFAULT '[]'::jsonb NOT NULL,
    issues text,
    summary text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT listening_rounds_responses_check CHECK ((responses >= 0))
);
CREATE TABLE meeting_agenda_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    meeting_id uuid NOT NULL,
    section text NOT NULL,
    entity_type text,
    entity_id uuid,
    title text NOT NULL,
    snapshot jsonb DEFAULT '{}'::jsonb NOT NULL,
    carried_over boolean DEFAULT false NOT NULL,
    reviewed boolean DEFAULT false NOT NULL,
    notes text,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT meeting_agenda_items_entity_type_check CHECK ((entity_type = ANY (ARRAY['metric'::text, 'quarterly_priority'::text, 'action'::text, 'issue'::text]))),
    CONSTRAINT meeting_agenda_items_section_check CHECK ((section = ANY (ARRAY['kpi_exceptions'::text, 'priorities'::text, 'previous_actions'::text, 'issues'::text, 'discussion'::text, 'new_actions'::text])))
);
CREATE TABLE meeting_attendees (
    meeting_id uuid NOT NULL,
    crew_member_id uuid NOT NULL,
    present boolean DEFAULT true NOT NULL
);
CREATE TABLE meetings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    type meeting_type NOT NULL,
    title text NOT NULL,
    scheduled_at timestamp with time zone NOT NULL,
    started_at timestamp with time zone,
    ended_at timestamp with time zone,
    status meeting_status DEFAULT 'scheduled'::meeting_status NOT NULL,
    facilitator_id uuid,
    summary text,
    notes text,
    rating integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT meetings_rating_check CHECK (((rating >= 1) AND (rating <= 10)))
);
CREATE TABLE metric_links (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    metric_id uuid NOT NULL,
    winning_move_id uuid,
    annual_goal_id uuid,
    quarterly_priority_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT metric_links_check CHECK ((num_nonnulls(winning_move_id, annual_goal_id, quarterly_priority_id) = 1))
);
CREATE TABLE metric_values (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    metric_id uuid NOT NULL,
    period_start date NOT NULL,
    value numeric,
    target numeric,
    note text,
    source text DEFAULT 'manual'::text NOT NULL,
    entered_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT metric_values_source_check CHECK ((source = ANY (ARRAY['manual'::text, 'csv'::text, 'integration'::text, 'seed'::text])))
);
CREATE TABLE metrics (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    description text,
    category metric_category NOT NULL,
    unit metric_unit DEFAULT 'number'::metric_unit NOT NULL,
    decimals integer DEFAULT 0 NOT NULL,
    frequency metric_frequency DEFAULT 'monthly'::metric_frequency NOT NULL,
    direction metric_direction DEFAULT 'higher_is_better'::metric_direction NOT NULL,
    target_value numeric,
    target_min numeric,
    target_max numeric,
    tolerance_pct numeric DEFAULT 10 NOT NULL,
    aggregation text DEFAULT 'stock'::text NOT NULL,
    owner_id uuid NOT NULL,
    comparable_key text,
    is_key boolean DEFAULT false NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    source text DEFAULT 'manual'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    in_weekly_scorecard boolean DEFAULT false NOT NULL,
    CONSTRAINT metrics_aggregation_check CHECK ((aggregation = ANY (ARRAY['flow'::text, 'stock'::text]))),
    CONSTRAINT metrics_check CHECK (((direction <> 'range'::metric_direction) OR ((target_min IS NOT NULL) AND (target_max IS NOT NULL) AND (target_min <= target_max)))),
    CONSTRAINT metrics_decimals_check CHECK (((decimals >= 0) AND (decimals <= 4))),
    CONSTRAINT metrics_source_check CHECK ((source = ANY (ARRAY['manual'::text, 'csv'::text, 'integration'::text]))),
    CONSTRAINT metrics_tolerance_pct_check CHECK ((tolerance_pct >= (0)::numeric))
);
CREATE TABLE milestones (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    winning_move_id uuid,
    title text NOT NULL,
    description text,
    target_date date NOT NULL,
    status rag_status DEFAULT 'not_started'::rag_status NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE north_star_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    north_star_id uuid NOT NULL,
    version integer NOT NULL,
    snapshot jsonb NOT NULL,
    change_summary text,
    changed_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE north_stars (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    mission text DEFAULT ''::text NOT NULL,
    vision text DEFAULT ''::text NOT NULL,
    financial_ambition text DEFAULT ''::text NOT NULL,
    target_end_state text DEFAULT ''::text NOT NULL,
    exit_equity_story text DEFAULT ''::text NOT NULL,
    buyer_proposition text DEFAULT ''::text NOT NULL,
    target_year integer,
    target_revenue numeric,
    target_ebitda numeric,
    target_ev numeric,
    baseline_revenue numeric,
    baseline_ebitda numeric,
    assumptions jsonb DEFAULT '[]'::jsonb NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    updated_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    last_change_summary text,
    "values" jsonb DEFAULT '[]'::jsonb NOT NULL,
    strategic_positioning text DEFAULT ''::text NOT NULL,
    market_opportunity text DEFAULT ''::text NOT NULL,
    strategic_value text DEFAULT ''::text NOT NULL,
    potential_buyers jsonb DEFAULT '[]'::jsonb NOT NULL
);
CREATE TABLE onboarding_milestones (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    step integer NOT NULL,
    title text NOT NULL,
    description text,
    deliverable text,
    lead text,
    owner_id uuid,
    start_week integer NOT NULL,
    end_week integer NOT NULL,
    due_date date,
    status text DEFAULT 'not_started'::text NOT NULL,
    completed_at timestamp with time zone,
    link_path text,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT onboarding_milestones_end_week_check CHECK (((end_week >= 0) AND (end_week <= 16))),
    CONSTRAINT onboarding_milestones_start_week_check CHECK (((start_week >= 0) AND (start_week <= 16))),
    CONSTRAINT onboarding_milestones_status_check CHECK ((status = ANY (ARRAY['not_started'::text, 'in_progress'::text, 'done'::text]))),
    CONSTRAINT onboarding_milestones_step_check CHECK (((step >= 1) AND (step <= 7)))
);
CREATE TABLE org_actions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    type org_action_type NOT NULL,
    title text NOT NULL,
    description text,
    priority issue_priority DEFAULT 'medium'::issue_priority NOT NULL,
    status gap_status DEFAULT 'open'::gap_status NOT NULL,
    owner_id uuid NOT NULL,
    target_date date,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    quarterly_priority_id uuid,
    annual_goal_id uuid
);
CREATE TABLE priority_milestones (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    priority_id uuid NOT NULL,
    title text NOT NULL,
    due_date date,
    done boolean DEFAULT false NOT NULL,
    done_at timestamp with time zone,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT priority_milestones_title_check CHECK (((length(title) >= 1) AND (length(title) <= 200)))
);
CREATE TABLE quarterly_priorities (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    quarter_id uuid NOT NULL,
    annual_goal_id uuid NOT NULL,
    title text NOT NULL,
    description text,
    measurable_outcome text,
    owner_id uuid NOT NULL,
    status rag_status DEFAULT 'on_track'::rag_status NOT NULL,
    progress integer DEFAULT 0 NOT NULL,
    start_date date,
    due_date date,
    carried_from_id uuid,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    success_criteria text,
    outcome priority_outcome,
    outcome_note text,
    CONSTRAINT quarterly_priorities_progress_check CHECK (((progress >= 0) AND (progress <= 100)))
);
CREATE TABLE quarterly_resets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    from_quarter_id uuid NOT NULL,
    to_quarter_id uuid NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    wins text,
    misses text,
    lessons text,
    constraints_notes text,
    summary_snapshot jsonb DEFAULT '{}'::jsonb NOT NULL,
    approved_by uuid,
    approved_at timestamp with time zone,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    is_annual boolean DEFAULT false NOT NULL,
    north_star_confirmed boolean DEFAULT false NOT NULL,
    stage_notes jsonb DEFAULT '{}'::jsonb NOT NULL,
    strategic_questions jsonb DEFAULT '[]'::jsonb NOT NULL,
    scorecard_review jsonb DEFAULT '{}'::jsonb NOT NULL,
    company_update text,
    CONSTRAINT quarterly_resets_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'approved'::text])))
);
CREATE TABLE quarters (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    year integer NOT NULL,
    quarter integer NOT NULL,
    start_date date NOT NULL,
    end_date date NOT NULL,
    status quarter_status DEFAULT 'planning'::quarter_status NOT NULL,
    theme text,
    approved_at timestamp with time zone,
    approved_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT quarters_quarter_check CHECK (((quarter >= 1) AND (quarter <= 4)))
);
CREATE TABLE success_conditions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title text NOT NULL,
    description text,
    status rag_status DEFAULT 'on_track'::rag_status NOT NULL,
    owner_id uuid,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE weekly_scorecards (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    week_start date NOT NULL,
    rows jsonb NOT NULL,
    recipients jsonb DEFAULT '[]'::jsonb NOT NULL,
    approved_by uuid,
    approved_at timestamp with time zone DEFAULT now() NOT NULL,
    sent_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE winning_moves (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title text NOT NULL,
    description text,
    measurable_outcome text,
    owner_id uuid NOT NULL,
    status rag_status DEFAULT 'on_track'::rag_status NOT NULL,
    progress integer DEFAULT 0 NOT NULL,
    start_date date,
    due_date date,
    sort_order integer DEFAULT 0 NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT winning_moves_progress_check CHECK (((progress >= 0) AND (progress <= 100)))
);
ALTER TABLE ONLY actions
    ADD CONSTRAINT actions_pkey PRIMARY KEY (id);
ALTER TABLE ONLY annual_goals
    ADD CONSTRAINT annual_goals_pkey PRIMARY KEY (id);
ALTER TABLE ONLY board_reports
    ADD CONSTRAINT board_reports_pkey PRIMARY KEY (id);
ALTER TABLE ONLY comments
    ADD CONSTRAINT comments_pkey PRIMARY KEY (id);
ALTER TABLE ONLY companies
    ADD CONSTRAINT companies_pkey PRIMARY KEY (id);
ALTER TABLE ONLY companies
    ADD CONSTRAINT companies_slug_key UNIQUE (slug);
ALTER TABLE ONLY crew_members
    ADD CONSTRAINT crew_members_pkey PRIMARY KEY (id);
ALTER TABLE ONLY decisions
    ADD CONSTRAINT decisions_pkey PRIMARY KEY (id);
ALTER TABLE ONLY dependencies
    ADD CONSTRAINT dependencies_from_type_from_id_to_type_to_id_key UNIQUE (from_type, from_id, to_type, to_id);
ALTER TABLE ONLY dependencies
    ADD CONSTRAINT dependencies_pkey PRIMARY KEY (id);
ALTER TABLE ONLY email_outbox
    ADD CONSTRAINT email_outbox_pkey PRIMARY KEY (id);
ALTER TABLE ONLY governance_items
    ADD CONSTRAINT governance_items_pkey PRIMARY KEY (id);
ALTER TABLE ONLY issues
    ADD CONSTRAINT issues_pkey PRIMARY KEY (id);
ALTER TABLE ONLY listening_rounds
    ADD CONSTRAINT listening_rounds_pkey PRIMARY KEY (id);
ALTER TABLE ONLY meeting_agenda_items
    ADD CONSTRAINT meeting_agenda_items_pkey PRIMARY KEY (id);
ALTER TABLE ONLY meeting_attendees
    ADD CONSTRAINT meeting_attendees_pkey PRIMARY KEY (meeting_id, crew_member_id);
ALTER TABLE ONLY meetings
    ADD CONSTRAINT meetings_pkey PRIMARY KEY (id);
ALTER TABLE ONLY metric_links
    ADD CONSTRAINT metric_links_pkey PRIMARY KEY (id);
ALTER TABLE ONLY metric_values
    ADD CONSTRAINT metric_values_metric_id_period_start_key UNIQUE (metric_id, period_start);
ALTER TABLE ONLY metric_values
    ADD CONSTRAINT metric_values_pkey PRIMARY KEY (id);
ALTER TABLE ONLY metrics
    ADD CONSTRAINT metrics_pkey PRIMARY KEY (id);
ALTER TABLE ONLY milestones
    ADD CONSTRAINT milestones_pkey PRIMARY KEY (id);
ALTER TABLE ONLY north_star_versions
    ADD CONSTRAINT north_star_versions_north_star_id_version_key UNIQUE (north_star_id, version);
ALTER TABLE ONLY north_star_versions
    ADD CONSTRAINT north_star_versions_pkey PRIMARY KEY (id);
ALTER TABLE ONLY north_stars
    ADD CONSTRAINT north_stars_pkey PRIMARY KEY (id);
ALTER TABLE ONLY onboarding_milestones
    ADD CONSTRAINT onboarding_milestones_pkey PRIMARY KEY (id);
ALTER TABLE ONLY org_actions
    ADD CONSTRAINT org_gaps_pkey PRIMARY KEY (id);
ALTER TABLE ONLY priority_milestones
    ADD CONSTRAINT priority_milestones_pkey PRIMARY KEY (id);
ALTER TABLE ONLY quarterly_priorities
    ADD CONSTRAINT quarterly_priorities_pkey PRIMARY KEY (id);
ALTER TABLE ONLY quarterly_resets
    ADD CONSTRAINT quarterly_resets_pkey PRIMARY KEY (id);
ALTER TABLE ONLY quarters
    ADD CONSTRAINT quarters_pkey PRIMARY KEY (id);
ALTER TABLE ONLY success_conditions
    ADD CONSTRAINT success_conditions_pkey PRIMARY KEY (id);
ALTER TABLE ONLY weekly_scorecards
    ADD CONSTRAINT weekly_scorecards_pkey PRIMARY KEY (id);
ALTER TABLE ONLY winning_moves
    ADD CONSTRAINT winning_moves_pkey PRIMARY KEY (id);
CREATE INDEX meeting_agenda_items_meeting_id_idx ON meeting_agenda_items USING btree (meeting_id);
CREATE INDEX priority_milestones_priority_id_idx ON priority_milestones USING btree (priority_id);
ALTER TABLE ONLY actions
    ADD CONSTRAINT actions_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id);
ALTER TABLE ONLY actions
    ADD CONSTRAINT actions_decision_id_fkey FOREIGN KEY (decision_id) REFERENCES decisions(id) ON DELETE SET NULL;
ALTER TABLE ONLY actions
    ADD CONSTRAINT actions_issue_id_fkey FOREIGN KEY (issue_id) REFERENCES issues(id) ON DELETE SET NULL;
ALTER TABLE ONLY actions
    ADD CONSTRAINT actions_listening_round_id_fkey FOREIGN KEY (listening_round_id) REFERENCES listening_rounds(id) ON DELETE SET NULL;
ALTER TABLE ONLY actions
    ADD CONSTRAINT actions_meeting_id_fkey FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE SET NULL;
ALTER TABLE ONLY actions
    ADD CONSTRAINT actions_metric_id_fkey FOREIGN KEY (metric_id) REFERENCES metrics(id) ON DELETE SET NULL;
ALTER TABLE ONLY actions
    ADD CONSTRAINT actions_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES crew_members(id);
ALTER TABLE ONLY actions
    ADD CONSTRAINT actions_quarterly_priority_id_fkey FOREIGN KEY (quarterly_priority_id) REFERENCES quarterly_priorities(id) ON DELETE SET NULL;
ALTER TABLE ONLY annual_goals
    ADD CONSTRAINT annual_goals_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES crew_members(id);
ALTER TABLE ONLY annual_goals
    ADD CONSTRAINT annual_goals_winning_move_id_fkey FOREIGN KEY (winning_move_id) REFERENCES winning_moves(id);
ALTER TABLE ONLY board_reports
    ADD CONSTRAINT board_reports_published_by_fkey FOREIGN KEY (published_by) REFERENCES users(id);
ALTER TABLE ONLY comments
    ADD CONSTRAINT comments_author_id_fkey FOREIGN KEY (author_id) REFERENCES users(id);
ALTER TABLE ONLY company_branding
    ADD CONSTRAINT company_branding_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES users(id);
ALTER TABLE ONLY crew_members
    ADD CONSTRAINT crew_members_reports_to_fkey FOREIGN KEY (reports_to) REFERENCES crew_members(id) ON DELETE SET NULL;
ALTER TABLE ONLY crew_members
    ADD CONSTRAINT crew_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY decisions
    ADD CONSTRAINT decisions_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id);
ALTER TABLE ONLY decisions
    ADD CONSTRAINT decisions_issue_id_fkey FOREIGN KEY (issue_id) REFERENCES issues(id) ON DELETE SET NULL;
ALTER TABLE ONLY decisions
    ADD CONSTRAINT decisions_meeting_id_fkey FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE SET NULL;
ALTER TABLE ONLY decisions
    ADD CONSTRAINT decisions_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES crew_members(id);
ALTER TABLE ONLY email_outbox
    ADD CONSTRAINT email_outbox_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id);
ALTER TABLE ONLY issues
    ADD CONSTRAINT issues_annual_goal_id_fkey FOREIGN KEY (annual_goal_id) REFERENCES annual_goals(id) ON DELETE SET NULL;
ALTER TABLE ONLY issues
    ADD CONSTRAINT issues_metric_id_fkey FOREIGN KEY (metric_id) REFERENCES metrics(id) ON DELETE SET NULL;
ALTER TABLE ONLY issues
    ADD CONSTRAINT issues_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES crew_members(id);
ALTER TABLE ONLY issues
    ADD CONSTRAINT issues_quarterly_priority_id_fkey FOREIGN KEY (quarterly_priority_id) REFERENCES quarterly_priorities(id) ON DELETE SET NULL;
ALTER TABLE ONLY issues
    ADD CONSTRAINT issues_raised_by_id_fkey FOREIGN KEY (raised_by_id) REFERENCES crew_members(id) ON DELETE SET NULL;
ALTER TABLE ONLY issues
    ADD CONSTRAINT issues_raised_in_meeting_id_fkey FOREIGN KEY (raised_in_meeting_id) REFERENCES meetings(id) ON DELETE SET NULL;
ALTER TABLE ONLY issues
    ADD CONSTRAINT issues_resolved_in_meeting_id_fkey FOREIGN KEY (resolved_in_meeting_id) REFERENCES meetings(id) ON DELETE SET NULL;
ALTER TABLE ONLY listening_rounds
    ADD CONSTRAINT listening_rounds_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id);
ALTER TABLE ONLY meeting_agenda_items
    ADD CONSTRAINT meeting_agenda_items_meeting_id_fkey FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE;
ALTER TABLE ONLY meeting_attendees
    ADD CONSTRAINT meeting_attendees_crew_member_id_fkey FOREIGN KEY (crew_member_id) REFERENCES crew_members(id) ON DELETE CASCADE;
ALTER TABLE ONLY meeting_attendees
    ADD CONSTRAINT meeting_attendees_meeting_id_fkey FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE;
ALTER TABLE ONLY meetings
    ADD CONSTRAINT meetings_facilitator_id_fkey FOREIGN KEY (facilitator_id) REFERENCES crew_members(id) ON DELETE SET NULL;
ALTER TABLE ONLY metric_links
    ADD CONSTRAINT metric_links_annual_goal_id_fkey FOREIGN KEY (annual_goal_id) REFERENCES annual_goals(id) ON DELETE CASCADE;
ALTER TABLE ONLY metric_links
    ADD CONSTRAINT metric_links_metric_id_fkey FOREIGN KEY (metric_id) REFERENCES metrics(id) ON DELETE CASCADE;
ALTER TABLE ONLY metric_links
    ADD CONSTRAINT metric_links_quarterly_priority_id_fkey FOREIGN KEY (quarterly_priority_id) REFERENCES quarterly_priorities(id) ON DELETE CASCADE;
ALTER TABLE ONLY metric_links
    ADD CONSTRAINT metric_links_winning_move_id_fkey FOREIGN KEY (winning_move_id) REFERENCES winning_moves(id) ON DELETE CASCADE;
ALTER TABLE ONLY metric_values
    ADD CONSTRAINT metric_values_entered_by_fkey FOREIGN KEY (entered_by) REFERENCES users(id);
ALTER TABLE ONLY metric_values
    ADD CONSTRAINT metric_values_metric_id_fkey FOREIGN KEY (metric_id) REFERENCES metrics(id) ON DELETE CASCADE;
ALTER TABLE ONLY metrics
    ADD CONSTRAINT metrics_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES crew_members(id);
ALTER TABLE ONLY milestones
    ADD CONSTRAINT milestones_winning_move_id_fkey FOREIGN KEY (winning_move_id) REFERENCES winning_moves(id) ON DELETE SET NULL;
ALTER TABLE ONLY north_star_versions
    ADD CONSTRAINT north_star_versions_changed_by_fkey FOREIGN KEY (changed_by) REFERENCES users(id);
ALTER TABLE ONLY north_star_versions
    ADD CONSTRAINT north_star_versions_north_star_id_fkey FOREIGN KEY (north_star_id) REFERENCES north_stars(id) ON DELETE CASCADE;
ALTER TABLE ONLY north_stars
    ADD CONSTRAINT north_stars_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES users(id);
ALTER TABLE ONLY onboarding_milestones
    ADD CONSTRAINT onboarding_milestones_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES crew_members(id) ON DELETE SET NULL;
ALTER TABLE ONLY org_actions
    ADD CONSTRAINT org_actions_annual_goal_id_fkey FOREIGN KEY (annual_goal_id) REFERENCES annual_goals(id) ON DELETE SET NULL;
ALTER TABLE ONLY org_actions
    ADD CONSTRAINT org_actions_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES crew_members(id);
ALTER TABLE ONLY org_actions
    ADD CONSTRAINT org_actions_quarterly_priority_id_fkey FOREIGN KEY (quarterly_priority_id) REFERENCES quarterly_priorities(id) ON DELETE SET NULL;
ALTER TABLE ONLY priority_milestones
    ADD CONSTRAINT priority_milestones_priority_id_fkey FOREIGN KEY (priority_id) REFERENCES quarterly_priorities(id) ON DELETE CASCADE;
ALTER TABLE ONLY quarterly_priorities
    ADD CONSTRAINT quarterly_priorities_annual_goal_id_fkey FOREIGN KEY (annual_goal_id) REFERENCES annual_goals(id);
ALTER TABLE ONLY quarterly_priorities
    ADD CONSTRAINT quarterly_priorities_carried_from_id_fkey FOREIGN KEY (carried_from_id) REFERENCES quarterly_priorities(id) ON DELETE SET NULL;
ALTER TABLE ONLY quarterly_priorities
    ADD CONSTRAINT quarterly_priorities_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES crew_members(id);
ALTER TABLE ONLY quarterly_priorities
    ADD CONSTRAINT quarterly_priorities_quarter_id_fkey FOREIGN KEY (quarter_id) REFERENCES quarters(id) ON DELETE CASCADE;
ALTER TABLE ONLY quarterly_resets
    ADD CONSTRAINT quarterly_resets_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES users(id);
ALTER TABLE ONLY quarterly_resets
    ADD CONSTRAINT quarterly_resets_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id);
ALTER TABLE ONLY quarterly_resets
    ADD CONSTRAINT quarterly_resets_from_quarter_id_fkey FOREIGN KEY (from_quarter_id) REFERENCES quarters(id);
ALTER TABLE ONLY quarterly_resets
    ADD CONSTRAINT quarterly_resets_to_quarter_id_fkey FOREIGN KEY (to_quarter_id) REFERENCES quarters(id);
ALTER TABLE ONLY quarters
    ADD CONSTRAINT quarters_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES users(id);
ALTER TABLE ONLY success_conditions
    ADD CONSTRAINT success_conditions_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES crew_members(id) ON DELETE SET NULL;
ALTER TABLE ONLY weekly_scorecards
    ADD CONSTRAINT weekly_scorecards_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES users(id);
ALTER TABLE ONLY winning_moves
    ADD CONSTRAINT winning_moves_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES crew_members(id);

-- ===========================================================================================
-- Single-company and engine extensions
-- ===========================================================================================
create unique index companies_singleton on companies ((true));
create unique index north_stars_singleton on north_stars ((true));
alter table company_branding add column id boolean primary key default true check (id);
alter table companies
  add column timezone text not null default 'Europe/London',
  add column business_model jsonb not null default '{}',
  add column reporting jsonb not null default '{}',
  add column config_version text;

alter table crew_members add column department text, add column active boolean not null default true;
create unique index crew_members_email on crew_members (lower(email)) where email is not null;

-- stable keys so configuration and agents can address plan items
alter table winning_moves add column key text unique;
alter table annual_goals add column key text unique;
alter table quarterly_priorities add column key text unique;

-- milestone ownership, state and dependencies (the Execution Agent works from these)
alter table priority_milestones
  add column key text unique,
  add column owner_id uuid references crew_members(id) on delete set null,
  add column status text not null default 'not_started' check (status in ('not_started','in_progress','blocked','done','cancelled')),
  add column blocker text,
  add column progress_pct int not null default 0 check (progress_pct between 0 and 100),
  add column last_update_at timestamptz,
  add column original_due_date date;
create table milestone_dependencies (
  milestone_id uuid not null references priority_milestones(id) on delete cascade,
  depends_on uuid not null references priority_milestones(id) on delete cascade,
  primary key (milestone_id, depends_on),
  check (milestone_id <> depends_on)
);
-- keep v1's done flag and v2's status consistent whichever is written
create function milestone_status_sync() returns trigger language plpgsql as $fn$
begin
  if tg_op = 'UPDATE' and new.done is distinct from old.done and new.status = old.status then
    new.status := case when new.done then 'done' else 'in_progress' end;
  end if;
  new.done := (new.status = 'done');
  if new.done and new.done_at is null then new.done_at := now(); end if;
  if not new.done then new.done_at := null; end if;
  return new;
end $fn$;
create trigger milestone_status_sync before insert or update on priority_milestones for each row execute function milestone_status_sync();

-- metrics computed deterministically by the runtime
alter table metrics
  add column key text unique,
  add column calc text,
  add column domain text;
alter table metrics drop constraint metrics_source_check;
alter table metrics add constraint metrics_source_check check (source in ('manual','csv','integration','calculated'));
alter table metric_values drop constraint metric_values_source_check;
alter table metric_values add constraint metric_values_source_check check (source in ('manual','csv','integration','seed','calculated'));

-- management actions created by agents link back to the case that produced them
alter table actions
  add column investigation_id uuid,
  add column intervention_id uuid,
  add column agent_action_id uuid,
  add column created_by_agent text,
  add column completion_note text;
alter table quarters add constraint quarters_year_quarter unique (year, quarter);

-- uniqueness that v1 expressed per company, restored for the single company
create unique index weekly_scorecards_week on weekly_scorecards (week_start);
create unique index board_reports_kind_period on board_reports (kind, period_start);
create unique index quarterly_resets_from_quarter on quarterly_resets (from_quarter_id);
create unique index crew_members_user on crew_members (user_id) where user_id is not null;
create unique index quarters_one_active on quarters ((true)) where status = 'active';
