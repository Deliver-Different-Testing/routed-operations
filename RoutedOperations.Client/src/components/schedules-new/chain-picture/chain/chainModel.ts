/**
 * The one model every design draws from. A design never reads a job or a schedule directly:
 * it gets a ChainModel, so the same picture works on Job Details and on the schedule editor.
 *
 * Two builders fill it (see buildChain.ts):
 *   - chainFromJobs()      from the real Job Details data (IJob[] = parent + child legs) plus ChainExtras
 *   - chainFromSchedule()  from the real schedule editor data (ChainBuilder's Leg[]) plus ChainExtras
 *
 * ChainExtras is the part the live system cannot give Job Details today (totes, workflow steps,
 * documents, automations per leg). In this lab it is sample data. In production it is one new
 * read endpoint; RVW_stpRoutedShipmentDetail already returns most of it.
 */

/** A place the freight stands still. */
export type StopKind = 'pickup' | 'depot' | 'airport' | 'delivery';

/** A movement between two stops. Words here are plain on purpose: no LHP, LH1, DEL. */
export type LegKind =
    | 'collection' // local van collects from the sender
    | 'linehaul' // truck between depots
    | 'flight' // plane between airports
    | 'delivery' // local van delivers to the receiver
    | 'direct' // one vehicle, door to door (a single-part job)
    | 'agent'; // an outside carrier or partner carries it

export type LegStatus = 'done' | 'active' | 'upcoming' | 'problem';

/** Something that is set up to happen on a leg or at a stop. One small mark each. */
export type BadgeKind =
    | 'workflow' // driver app steps (questions, checks)
    | 'scan' // items or totes are scanned
    | 'photo' // a photo is required
    | 'signature' // a signature is required
    | 'document' // a PDF or form is generated
    | 'automation' // an automation rule fires
    | 'notification' // a text or email goes to someone
    | 'tote' // items are packed into, carried in, or unpacked from a tote
    | 'exception'; // something went wrong here

/** set-up = will happen (schedule view, or a leg not started). done / due / failed = what happened on this job. */
export type BadgeState = 'set-up' | 'done' | 'due' | 'failed';

export interface ChainBadge {
    kind: BadgeKind;
    state: BadgeState;
    /** Plain words, one short line: "Driver scans each item". */
    label: string;
    /** Drill-down lines shown on hover or click. Never needed to read the picture. */
    detail: string[];
    /** How many (3 photos, 2 automations). Omit for one. */
    count?: number;
    /** Where this is set up in the system, for the "take me there" link. */
    settingsPath?: string;
    /** Storyboard: the fields behind this mark. */
    fields?: FieldMap[];
}

/**
 * One value a card uses and exactly where it comes from. Developer-facing: shown behind the
 * "Field mappings" link so the team can check the wiring without it cluttering the picture.
 */
export interface FieldMap {
    /** Plain label, as on the hover card: "Depot". */
    label: string;
    /** The value on this job or schedule. Undefined = blank here. */
    value?: string;
    /** The property the page already holds: "IJob.fromSuburbName". */
    api: string;
    /** Table and column behind it. */
    db: string;
    /** How the value is chosen, one line. */
    rule?: string;
    /** always = the system fills it on every record. optional = a person can leave it blank. new = this page does not receive it today. */
    presence: 'always' | 'optional' | 'new';
    /** What is shown when it is blank. */
    ifBlank?: string;
    /** On the card face (true) or only in the hover (false). */
    onCard?: boolean;
}

/** The fixed two lines on a card. Both come from fields that are always filled, so every card reads the same. */
export interface CardFace {
    /** The kind, a fixed word: "Pickup", "Depot", "Line haul". */
    title: string;
    /** One always-present value: a suburb, a depot name, a vehicle. */
    line: string;
}

export type Vehicle = 'truck' | 'van' | 'car';

export interface ToteLoad {
    /** What happens to totes here. */
    action: 'packed' | 'carried' | 'unpacked';
    totes: number;
    items: number;
    /** Items scanned into a tote that do not match, if any. */
    mismatches?: number;
    toteLabels?: string[];
}

export interface ChainStop {
    id: string;
    kind: StopKind;
    /** "Remuera Clinic", "Auckland depot", "Auckland Airport". */
    name: string;
    /** Suburb or city, one or two words. */
    place: string;
    /** Planned or actual time as display text, already formatted. */
    time?: string;
    badges: ChainBadge[];
    /** Totes packed or unpacked at this stop. */
    tote?: ToteLoad;
    /** Storyboard: the fixed card text and the fields behind it. */
    face?: CardFace;
    fields?: FieldMap[];
    /** Schedule only: this end is an area holding many addresses, not one address. */
    many?: boolean;
}

export interface ChainLeg {
    id: string;
    kind: LegKind;
    /** One plain sentence: "Truck from Auckland depot to Auckland Airport". */
    label: string;
    fromStopId: string;
    toStopId: string;
    status: LegStatus;
    /**
     * Job Details only: the job id of the tab this leg belongs to, and its job number.
     * Clicking the leg selects that tab; selecting the tab highlights this leg.
     */
    jobId?: number;
    jobNo?: string;
    /** Who or what carries it: driver name, "NZ523", "Mainfreight (agent)". */
    carrier?: string;
    /** Service name as the system shows it today ("Linehaul Overnight"), for the drill-down only. */
    serviceName?: string;
    depart?: string;
    arrive?: string;
    badges: ChainBadge[];
    /** Totes on this leg. */
    tote?: ToteLoad;
    /** Storyboard: the fixed card text and the fields behind it. */
    face?: CardFace;
    fields?: FieldMap[];
    /** Which drawing a road leg uses. From the job's vehicle; a schedule leg has none stored, so it is the default for its kind. */
    vehicle?: Vehicle;
    /** An outside carrier does this leg. A small mark, not a different card. */
    partner?: string;
    /** Job only: how many items this leg's job holds. */
    items?: number;
    /** Job only: the status tone Job Details already colours its status pill by (utils/jobStatus.ts). */
    tone?: 'void' | 'done' | 'dispatched' | 'pending';
    /** Job only: the status words as the job header shows them. */
    statusLabel?: string;
    /** Job only: the name of this job's tab ("LHP", "LH1", "DEL"). */
    tab?: string;
}

export interface ChainModel {
    /** job = a real delivery with progress. schedule = the plan that makes such deliveries. */
    subject: 'job' | 'schedule';
    /** "KT2103CRT" or the schedule name. */
    title: string;
    /** "6 specimen boxes", shown at the start of the chain. */
    itemsLabel: string;
    itemCount: number;
    stops: ChainStop[];
    /** In travel order. legs[i].toStopId === legs[i+1].fromStopId. */
    legs: ChainLeg[];
    /** Schedule only: "Monday to Friday", "Weekly on Tuesday". */
    runsOn?: string;
}

/** Props every design's picture component takes. Keep this identical across designs. */
export interface ChainPictureProps {
    model: ChainModel;
    /**
     * The highlighted leg. null = the whole chain (the parent job tab, or a schedule with nothing picked).
     * Changing it must not change the layout of the picture: only which leg is highlighted.
     */
    selectedLegId: string | null;
    onSelectLeg: (legId: string | null) => void;
}

/** Sample-data shape of the new read endpoint. Keys are job ids (job view) or leg indexes (schedule view). */
export interface ChainExtras {
    itemsLabel: string;
    itemCount: number;
    /** Badges and totes per leg, keyed by job id (as string) or by schedule leg index (as string). */
    legs: Record<string, {badges: ChainBadge[]; tote?: ToteLoad; carrier?: string; status?: LegStatus}>;
    /** Badges and totes per stop, keyed by the stop id the builder produces ("s0", "s1", ...). */
    stops: Record<string, {badges: ChainBadge[]; tote?: ToteLoad}>;
}

/** Plain-word names, shared so every design uses the same words. */
export const LEG_WORDS: Record<LegKind, {noun: string; verb: string}> = {
    collection: {noun: 'Collection', verb: 'Collected by van'},
    linehaul: {noun: 'Truck', verb: 'Travels by truck'},
    flight: {noun: 'Flight', verb: 'Flies'},
    delivery: {noun: 'Delivery', verb: 'Delivered by van'},
    direct: {noun: 'Direct', verb: 'Picked up and delivered by one driver'},
    agent: {noun: 'Partner carrier', verb: 'Carried by a partner'},
};

export const STOP_WORDS: Record<StopKind, string> = {
    pickup: 'Pickup point',
    depot: 'Depot',
    airport: 'Airport',
    delivery: 'Delivery point',
};

export const BADGE_WORDS: Record<BadgeKind, string> = {
    workflow: 'Driver steps',
    scan: 'Scan',
    photo: 'Photo',
    signature: 'Signature',
    document: 'Document',
    automation: 'Automation',
    notification: 'Message',
    tote: 'Tote',
    exception: 'Problem',
};
