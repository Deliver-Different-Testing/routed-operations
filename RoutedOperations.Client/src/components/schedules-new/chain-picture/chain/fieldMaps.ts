/**
 * The card text and the field behind every value, for both builders. This file is the wiring
 * list: each entry names the property the page already holds and the table and column behind it.
 * Names were read from the source at the commits in SOURCES.md (entity classes, JobMappings.Core.cs,
 * JobLegRole.cs, ChainBuilder.tsx and the migrations). Nothing here is sample data.
 */
import type {BadgeKind, CardFace, FieldMap} from './chainModel';
import type {CollectionLeg, DeliveryLeg, LinehaulLeg, ScheduleLookups} from './scheduleTypes';

type P = FieldMap['presence'];
const f = (label: string, value: string | undefined | null, api: string, db: string, presence: P, o: Partial<FieldMap> = {}): FieldMap =>
    ({label, value: value?.toString().trim() || undefined, api, db, presence, ...o});

const clean = (s: string | undefined | null) => (s?.trim() ? s.trim() : undefined);

// ── Schedules ───────────────────────────────────────────────────────

const days = (w: number[] | null) => {
    const d = w ?? [1, 1, 1, 1, 1, 0, 0];
    return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].filter((_, i) => d[i] === 1).join(' ') || 'No days';
};
const mins = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);
const BASE_ZONES = 'Depot base zones';

export function scheduleLinehaulCard(leg: LinehaulLeg, look: ScheduleLookups): {face: CardFace; fields: FieldMap[]; partner?: string} {
    const run = leg.linehaulRunId !== null ? look.runs[leg.linehaulRunId] : undefined;
    const flight = run?.mode === 'flight';
    const partner = run?.mode === 'agent' ? clean(run.carrier) : undefined;
    const name = clean(leg.name) ?? clean(run?.name);
    const depot = (id: number | null) => (id !== null ? look.depots[id]?.name : undefined);
    return {
        face: {title: flight ? 'Flight' : 'Line haul', line: name ?? 'Run not set'},
        partner,
        fields: [
            f('Kind', flight ? 'Flight' : 'Line haul', 'linehaulRuns[].mode (to add to the editor lookup)', 'tblbulkLinehaulRun.Mode (1 = road, 2 = flight)', 'new',
                {onCard: true, rule: 'Mode 2 draws the plane. The column exists and is never null; the schedule editor just does not load it yet.'}),
            f('Run', name, 'Leg.name, else linehaulRuns[].runName', 'tblBulkScheduleLinehaul.Name, else LinehaulRunId → tblbulkLinehaulRun.RunName', 'always',
                {onCard: true, ifBlank: 'Run not set'}),
            f('From depot', depot(leg.fromDepotId), 'Leg.fromDepotId → depots[].name', 'tblBulkScheduleLinehaul.FromDepotId → tblBulkRegion.Name', 'always'),
            f('To depot', depot(leg.toDepotId), 'Leg.toDepotId → depots[].name', 'tblBulkScheduleLinehaul.ToDepotId → tblBulkRegion.Name', 'always'),
            f('Service', leg.speedId !== null ? look.speeds[leg.speedId] : undefined, 'Leg.speedId → speeds[].name', 'tblBulkScheduleLinehaul.SpeedId → tucJobType.ucjtName', 'optional', {ifBlank: 'Not set'}),
            f('Runs on', days(leg.weekDay), 'Leg.weekDay', 'tblBulkScheduleLinehaul.WeekDay', 'always', {rule: 'Blank in the table means Monday to Friday, as in the editor.'}),
            f('Transit', mins(leg.transitMinutes), 'Leg.transitMinutes', 'tblBulkScheduleLinehaul.Minutes', 'always'),
            f('Day', leg.dayOffset ? `Arrives ${leg.dayOffset} day${leg.dayOffset === 1 ? '' : 's'} later` : 'Same day', 'Leg.dayOffset', 'tblBulkScheduleLinehaul.DepartureAdvanceDays', 'always'),
            f('Leaves', clean(run?.departs), 'linehaulRuns[].despatchTime (to add)', 'tblbulkLinehaulRun.DespatchTime', 'optional', {ifBlank: 'No time set on the run'}),
            f('Partner carrier', partner, 'linehaulRuns[].defaultAgent (to add)', 'tblbulkLinehaulRun.DefaultAgentId → tucAgents.ucagName', 'optional',
                {onCard: !!partner, ifBlank: 'None', rule: 'When set, the card gets the small partner mark.'}),
            f('Vehicle', undefined, 'none', 'none: a run stores no vehicle', 'optional', {ifBlank: 'Not stored on a schedule. Drawn as a truck; a job shows its own vehicle.'}),
        ],
    };
}

export function scheduleLocalLegCard(leg: CollectionLeg | DeliveryLeg, look: ScheduleLookups): {face: CardFace; fields: FieldMap[]} {
    const title = leg.type === 'collection' ? 'Collection' : 'Delivery';
    const service = leg.speedId !== null ? look.speeds[leg.speedId] : undefined;
    return {
        face: {title, line: service ?? 'Service not set'},
        fields: [
            f('Kind', title, 'Leg.type', leg.type === 'collection' ? 'tblBulkRunSchedule.BookPickup / PickupRatingSpeed set' : 'tblBulkRunSchedule day row', 'always',
                {onCard: true, rule: 'No leg-type column exists: the kind is which columns hold the leg.'}),
            f('Service', service, 'Leg.speedId → speeds[].name',
                `tblBulkRunSchedule.${leg.type === 'collection' ? 'PickupRatingSpeed' : 'SpeedId'} → tucJobType.ucjtName`, 'optional', {onCard: true, ifBlank: 'Service not set'}),
            f('Vehicle', undefined, 'none', 'none: a schedule stores no vehicle', 'optional', {ifBlank: 'Not stored on a schedule. Drawn as a van; a job shows its own vehicle.'}),
        ],
    };
}

/** The open end of a template: an area, never one address. */
export function scheduleAreaCard(leg: CollectionLeg | DeliveryLeg, look: ScheduleLookups): {face: CardFace; fields: FieldMap[]} {
    const pickup = leg.type === 'collection';
    const group = leg.postcodeGroupId !== null ? look.deliveryAreas[leg.postcodeGroupId] : undefined;
    const fields: FieldMap[] = [
        f('Kind', pickup ? 'Pickup area' : 'Delivery area', 'Leg.type', `the schedule's ${leg.type} leg`, 'always',
            {onCard: true, rule: 'A schedule is a template: this end is any address in the area, so no address is shown.'}),
        f('Zone group', group ?? BASE_ZONES, 'Leg.postcodeGroupId → postcodeGroups[].name',
            `tblBulkRunSchedule.${pickup ? 'PickupPostcodeGroupId' : 'PostcodeGroupId'} → zone group name`, 'always',
            {onCard: true, rule: `No group chosen = "${BASE_ZONES}", the editor's own wording.`}),
        f('Zones', leg.zones.length ? leg.zones.join(', ') : undefined, 'Leg.zones', `${pickup ? 'BulkPickupZoneSchedule' : 'BulkZoneSchedule'}.Zone (ScheduleId = the day row)`, 'optional', {ifBlank: 'All zones in the group'}),
    ];
    if (leg.type === 'delivery') {
        fields.push(f('Delivered from', look.depots[leg.regionId]?.name, 'Leg.regionId → depots[].name', 'tblBulkRunSchedule.Region → tblBulkRegion.Name', 'always'));
    }
    return {face: {title: pickup ? 'Pickup area' : 'Delivery area', line: group ?? BASE_ZONES}, fields};
}

export function scheduleDepotCard(name: string | undefined, airport: boolean): {face: CardFace; fields: FieldMap[]} {
    return {
        face: {title: 'Depot', line: name ?? 'Depot not chosen'},
        fields: [
            f('Kind', airport ? 'Depot (airport)' : 'Depot', 'Leg.type = depot, or a line haul leg\'s from / to depot', 'tblBulkRegion', 'always',
                {onCard: true, rule: airport ? 'Drawn as an airport because a flight run (Mode 2) touches it. There is no airport flag on a depot.' : undefined}),
            f('Depot', name, 'Leg.depotId / fromDepotId / toDepotId → depots[].name',
                'tblBulkRunSchedule.PickupDepotId, tblBulkScheduleLinehaul.FromDepotId / ToDepotId → tblBulkRegion.Name', 'always',
                {onCard: true, ifBlank: 'Depot not chosen', rule: 'A missing line haul depot is saved as 0, not null: treat 0 as "not chosen".'}),
        ],
    };
}

export function scheduleClientAddressCard(direct: boolean): {face: CardFace; fields: FieldMap[]} {
    return {
        face: {title: 'Pickup', line: direct ? 'Direct from sender' : 'Client address'},
        fields: [
            f('Kind', 'Pickup', 'first depot Leg.clientAddress / Leg.directOrigin', 'tblBulkRunScheduleHeader.OriginType (depot / client / direct)', 'always',
                {onCard: true, rule: 'The origin is the client\'s own address on each job, so the template shows the words, not an address.'}),
        ],
    };
}

// ── Marks ───────────────────────────────────────────────────────────

/** The yes/no marks. `job` = what proves it happened on a job; `schedule` = what proves it is set up. */
export function markFields(kind: BadgeKind, subject: 'job' | 'schedule'): FieldMap[] {
    const job = subject === 'job';
    switch (kind) {
        case 'workflow': return [
            f('Custom workflow', 'Yes', 'new: hasWorkflow on the leg', job
                ? 'JobWorkflowStep.JobId (steps: TemplateDetailId → tucEventTemplateDetail, done = CompletedAt)'
                : 'tucEventTemplate where ucetIsActive = 1 and ucetClientId = the schedule\'s client and/or ucetSpeedId = the leg\'s service', 'new',
            {onCard: true, rule: 'Custom = a template for this client, this service, or both (same order as WorkflowResolutionService). The tenant default template does not count. Scan, photo and signature are steps inside it.'}),
        ];
        case 'automation': return [
            f('Automation', 'Yes', 'new: hasAutomation on the leg', job
                ? 'AutomationExecutionLog.JobId (RuleName, ExecutedDate, Success)'
                : 'AutomationRules where IsActive = 1 and IsDeleted = 0 and the client and service match (AllCustomers / CustomerIds, AllSpeeds / SpeedIds)', 'new',
            {onCard: true, rule: 'Yes when at least one rule matches. Rules key on client and service, never on a schedule, so a schedule leg matches through its client and service.'}),
        ];
        case 'notification': return [
            f('Notification', 'Yes', 'new: hasNotification on the leg', job
                ? 'tucEvent.ucevJobID with ucevNotificationSent, or an AutomationExecutionLog row whose rule has a send action'
                : 'JobStatusNotification (ClientID, Active), or AutomationActions with an email / text ActionType on a matching rule', 'new',
            {onCard: true, rule: 'Two places can message someone: status notifications per client, and automation actions. Yes when either exists.'}),
        ];
        case 'tote': return [
            f('Totes', 'Yes', 'new: totes on the leg', job
                ? 'tblLinehaulToteItem.SourceJobId → tblLinehaulTote (ToteBarcode, LinehaulRunId, IsClosed)'
                : 'no schedule setting: totes exist only once items are scanned', job ? 'new' : 'optional',
            {onCard: true, rule: job ? 'Count = totes holding an item of this job that has not been removed (RemovedAt is null).' : 'Shown on a job only.'}),
        ];
        case 'exception': return [
            f('Problem', 'Yes', 'new: item counts per shipment', 'tblLinehaulToteItem counted against the job\'s items (RVW_stpRoutedShipmentDetail does this count today)', 'new',
                {onCard: true, rule: 'Yes when fewer items are in totes than the job holds.'}),
        ];
        default: return [];
    }
}
