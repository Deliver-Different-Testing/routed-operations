// Part 4 of the BulkService port - internal-staff direct-insert flow.
//
// Ported verbatim from BulkImportHyper/Application/Core/Services/BulkService.cs
// (StaffImport method + helper block). Kept in its own partial file so the
// three-file split at BulkImportServiceV2 stays coherent; StaffImport is
// self-contained and shares only the IHttpContextAccessor + DbContext with
// the rest of the partial class.
//
// Feature 4 (2026-07-23) - Staff Import now supports BOTH tenants. NZ jobs
// go through INT_stpJob_BulkInsertAsync; US jobs go through
// DD_stpJob_InsertExceleratorAsync (91-param variant). Controller-side
// country gate has been removed; the Internal claim gate remains.
//
// DEVIATIONS FROM SOURCE
//   - Base class: source uses BaseService(IDbContextFactory<DespatchContext>),
//     port uses IDbContextFactory<DynamicDespatchDbContext> - inherited from
//     the partial class ctor.
//   - Namespaces: `BulkImport.Application.*` -> `RoutedOperations.Core.*`.
//   - DD_stpJob_InsertExceleratorAsync now takes 91 params (3 new tail params
//     forceTucJobPush / jobBookingID / pickupReadyDateTime - same defaults
//     as BulkImportJobFactory: false, 0, @Time).
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;
using RoutedOperations.Core.Application.Dtos.BulkImport.Common;
using RoutedOperations.Core.Application.Services.Courier;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain.Despatch;
using Serilog;

namespace RoutedOperations.Core.Application.Services.BulkImport;

public partial class BulkImportServiceV2
{
    /// <summary>
    /// Staff Import - Allows internal staff to import job data directly from
    /// spreadsheet into the live tucJob table. Reads all fields from the
    /// spreadsheet row-dictionary and inserts via per-tenant SPs. ClientID
    /// is read from each row's data.
    /// </summary>
    public async Task<StaffImportResponse> StaffImport(int contactId, StaffImportRequest request)
    {
        var response = new StaffImportResponse(request.MessageId);
        var successCount = 0;
        var rowNumber = 0;

        // Cache client lookups so a 1000-row batch doesn't hit the DB 1000
        // times for the same client. Anonymous type -> `dynamic` to preserve
        // the source's late-bound property shape.
        var clientCache = new Dictionary<int, dynamic>();
        var clientCodeCache = new Dictionary<string, dynamic>();
        var clientFacts = new Dictionary<int, TruckClientFacts>();
        var staffAliases = new Dictionary<int, List<TblBulkSuburbAlias>>();
        var staffAliasNames = new Dictionary<int, string>();
        Func<string, string> staffExactSuburb = null;

        try
        {
            // Feature 4 - Staff Import now supports both tenants. The NZ
            // early-return has been removed; tenant branching happens per-row
            // below (INT_stpJob_BulkInsertAsync vs DD_stpJob_InsertExceleratorAsync).
            var isNz = IsNzTenant();

            Log.Information("({RequestMessageId})({ContactId}) [StaffImport] Starting staff import with {Count} jobs (tenant={Nz})", request.MessageId, contactId, request.Jobs.Count(), isNz ? "NZ" : "US");

            // Get StaffId from contact for opID parameter
            var opId = await Context.TucClientContacts
                .Where(c => c.UcctId == contactId)
                .Select(c => c.StaffId)
                .FirstOrDefaultAsync();

            // NZ truck rows are collected in the loop and inserted after it. Empty
            // when no row can be a truck row, so a P2P import costs one query.
            var truckSpeedIds = isNz
                ? await Context.TucJobTypes.Where(t => t.TruckJobEntry == true).Select(t => t.UcjtId).ToListAsync()
                : [];
            // An AU file names the vehicle; loaded once for the whole file. US (UC-1171) takes the
            // file's vehicle, else the booking page's default, loaded per client (usVehicleChoices).
            var isAu = IsAuTenant();
            var isUs = IsUsTenant();
            var usVehicleChoices = new Dictionary<int, (IReadOnlyList<BulkVehicleSize> Sizes, string? ContactDefault)>();
            var staffVehicles = isAu
                ? await Context.VehicleSizes
                    .Select(v => new BulkVehicle(v.VehicleSizeId, v.VehicleName))
                    .ToListAsync()
                : new List<BulkVehicle>();
            var truckInputs = new List<TruckRowInput>();
            var truckRowNumbers = new List<(int RowNumber, string JobNumber)>();
            var itemJobs = new List<P2PItemJob>();

            foreach (var jobData in request.Jobs)
            {
                rowNumber++;
                try
                {
                    // Get ClientID from the job data - supports ClientID, Client_ID, ClientCode
                    var clientId = GetIntValue(jobData, "ClientID", "ClientId", "Client_ID", "clientid");
                    var clientCode = GetStringValue(jobData, "ClientCode", "Client_Code", "clientcode");

                    dynamic client = null;

                    if (clientId is > 0)
                    {
                        if (!clientCache.TryGetValue(clientId.Value, out client))
                        {
                            var dbClient = await Context.TucClients
                                .Where(c => c.UcclId == clientId.Value && c.UcclActive)
                                .Select(c => new { Id = c.UcclId, Code = c.UcclCode, Name = c.UcclName, c.JobPrefix })
                                .FirstOrDefaultAsync();

                            if (dbClient != null)
                            {
                                client = dbClient;
                                clientCache[clientId.Value] = client;
                            }
                        }
                    }
                    else if (!string.IsNullOrWhiteSpace(clientCode))
                    {
                        var codeKey = clientCode.Trim().ToUpperInvariant();
                        if (!clientCodeCache.TryGetValue(codeKey, out client))
                        {
                            var dbClient = await Context.TucClients
                                .Where(c => c.UcclCode.ToUpper() == codeKey && c.UcclActive)
                                .Select(c => new { Id = c.UcclId, Code = c.UcclCode, Name = c.UcclName, c.JobPrefix })
                                .FirstOrDefaultAsync();

                            if (dbClient != null)
                            {
                                client = dbClient;
                                clientCodeCache[codeKey] = client;
                            }
                        }
                    }

                    if (client == null)
                    {
                        throw new Exception($"Client not found. ClientID: {clientId}, ClientCode: {clientCode}");
                    }

                    // Before the job number below, so a refused row uses none. Thrown
                    // so the row catch reports it and the rest of the file still books.
                    var clientRefA = StaffReference(jobData, "ClientRefA", "Client Ref A", "clientrefa", "Ref A", "Reference A");
                    var clientRefB = StaffReference(jobData, "ClientRefB", "Client Ref B", "clientrefb", "Ref B", "Reference B");
                    var referenceRefusals = await ReferenceRefusals(
                        [new ReferenceCheckRow(rowNumber, (int)client.Id, clientRefA ?? string.Empty, clientRefB ?? string.Empty)
                        ],
                        clientFacts);
                    if (referenceRefusals.TryGetValue(rowNumber, out var referenceRefusal))
                    {
                        throw new Exception(referenceRefusal);
                    }

                    // Dates - support both BookDate and DeliveryDate (Despatch_Root legacy).
                    // UC #881: read in the tenant's order (NZ dd/MM, US MM/dd), not the
                    // host culture's, and refuse a cell that cannot be read rather than
                    // booking it on some other day. Before the job number, so a refused
                    // row uses none. A blank date is the tenant's today, not the host's.
                    var rowBookDate = StaffCellDate(jobData, !isNz, "Book date not recognised.",
                        "BookDate", "Book Date", "bookdate", "DeliveryDate", "Delivery Date");
                    var bookDate = rowBookDate ?? TimeZoneUtility.GetTenantToday(_httpContextAccessor);
                    var bookTime = StaffCellBookTime(jobData, bookDate, "Book time not recognised.",
                        "BookTime", "Book Time", "booktime", "DeliveryTime", "Delivery Time");

                    var jobNumber = GetStringValue(jobData, "JobNumber", "Job Number", "jobnumber");

                    // Auto-generate job number if not provided or empty. Uses the
                    // shared AssignJobNumbersAsync SP that stamps a client-prefixed
                    // 4-digit sequence (same as the wizard's AUTOGENERATE flag).
                    if (string.IsNullOrWhiteSpace(jobNumber) || jobNumber.ToUpper() == "AUTOGENERATE")
                    {
                        int currentJobNumber = await Context.AssignJobNumbersAsync(client.Id, 1);
                        string prefix = string.IsNullOrWhiteSpace(client.JobPrefix) ? client.Id.ToString() : client.JobPrefix.Trim();
                        jobNumber = $"{prefix}{currentJobNumber.ToString().PadLeft(4, '0')}";
                    }


                    var contact = GetStringValue(jobData, "Contact", "FromContact", "contact", "ContactName");
                    var amount = GetDecimalValue(jobData, "Amount", "amount") ?? 0;
                    var baseAmount = isAu ? GetDecimalValue(jobData, "Base", "BaseAmount", "Base Amount", "base") : null;
                    var fuelAmount = isAu ? GetDecimalValue(jobData, "Fuel", "FuelAmount", "Fuel Amount", "fuel") : null;
                    var driverPayCell = isAu ? GetDecimalValue(jobData, "DriverPay", "Driver Pay", "driverpay") : null;
                    var speedId = GetIntValue(jobData, "Speed", "SpeedId", "speed", "SpeedID");

                    var fromCompany = GetStringValue(jobData, "FromCompany", "From Company", "fromcompany");
                    var fromAddress = GetStringValue(jobData, "FromAddress", "From Address", "fromaddress");
                    var fromSuburb = GetStringValue(jobData, "FromSuburb", "From Suburb", "fromsuburb");
                    var fromCity = GetStringValue(jobData, "FromCity", "From City", "fromcity");
                    var fromState = GetStringValue(jobData, "FromState", "From State", "fromstate");
                    var fromPostCode = GetIntValue(jobData, "FromPostCode", "From PostCode", "frompostcode");
                    var fromZipCode = GetIntValue(jobData, "FromZipCode", "From Zip Code", "fromzipcode");

                    var toCompany = GetStringValue(jobData, "ToCompany", "To Company", "tocompany", "CompanyName");
                    var toAddress = GetStringValue(jobData, "ToAddress", "To Address", "toaddress");
                    var toSuburb = GetStringValue(jobData, "ToSuburb", "To Suburb", "tosuburb");
                    var toCity = GetStringValue(jobData, "ToCity", "To City", "tocity");
                    var toState = GetStringValue(jobData, "ToState", "To State", "tostate");
                    var toPostCode = GetIntValue(jobData, "ToPostCode", "To PostCode", "topostcode");
                    var toZipCode = GetIntValue(jobData, "ToZipCode", "To Zip Code", "tozipcode");

                    // #333: book the suburb the client remembered in Fix Suburbs,
                    // the same lookup the routed import uses, so both agree. An
                    // exact tucSuburb name still wins over the (normalised) alias.
                    if (isNz)
                    {
                        var aliases = await StaffClientAliasesAsync((int)client.Id, staffAliases, staffAliasNames);
                        async Task<string> StaffSuburb(string raw, int? postCode)
                        {
                            var aliased = AliasedSuburbName(aliases, staffAliasNames, (int)client.Id, raw, postCode?.ToString());
                            if (aliased == null)
                            {
                                return raw;
                            }

                            staffExactSuburb ??= BulkSuburbAliases.ExactSuburbMatcher(
                                await Context.TucSuburbs.AsNoTracking().Select(s => s.UcsuName).ToListAsync());
                            return staffExactSuburb(raw) ?? aliased;
                        }
                        fromSuburb = await StaffSuburb(fromSuburb, fromPostCode);
                        toSuburb = await StaffSuburb(toSuburb, toPostCode);
                    }
                    var toContact = GetStringValue(jobData, "ToContact", "To Contact", "tocontact");
                    var toContactPhone = GetStringValue(jobData, "ToContactPhone", "To Contact Phone", "tocontactphone");

                    var qtyCell = GetStringValue(jobData, "Qty", "Quantity", "qty", "Items");
                    if (!BulkQuantity.TryParseCell(qtyCell, out var qty))
                    {
                        throw new Exception($"{BulkQuantity.RangeMessage} This row has '{qtyCell}'.");
                    }
                    var size = GetIntValue(jobData, "Size", "size", "VehicleSize");
                    var weight = GetDoubleValue(jobData, "Weight", "weight");
                    var totalWeight = GetDecimalValue(jobData, "TotalWeight", "Total Weight", "totalweight");
                    var courierId = GetIntValue(jobData, "CourierId", "Courier Id", "courierid", "CourierID");
                    var courierCode = GetStringValue(jobData, "CourierCode", "Courier Code", "couriercode");

                    // Resolve courier: prefer explicit CourierId if it exists in tucCourier,
                    // otherwise look up by CourierCode.
                    if (courierId is > 0)
                    {
                        var courierExists = await Context.TucCouriers.AnyAsync(c => c.UccrId == courierId.Value);
                        if (!courierExists)
                        {
                            courierId = null;
                        }
                    }
                    if (!courierId.HasValue && !string.IsNullOrWhiteSpace(courierCode))
                    {
                        // M4d: prefer a courier this client may use when a code is shared.
                        var ownAgentId = await Context.OwnClientDriverAgentIdAsync((int)client.Id);
                        courierId = await Context.TucCouriers
                            .Where(c => c.Code == courierCode.Trim() && c.Active)
                            .OrderBy(c => c.NpAgentId == ownAgentId
                                || !Context.TucAgents.Any(a => a.UcagId == c.NpAgentId && a.AgentKind == AgentKinds.ClientDriver) ? 0 : 1)
                            .Select(c => (int?)c.UccrId)
                            .FirstOrDefaultAsync();
                    }
                    // M4d: a Client Driver can't take tenant work (allowed only on its own type-7 client).
                    if (courierId.HasValue && await Context.IsRefusedForClientAsync((int)client.Id, courierId.Value))
                    {
                        throw new Exception(CourierCandidateFilter.RefusalMessage);
                    }

                    var ourRef = GetStringValue(jobData, "OurRef", "Our Ref", "ourref");
                    var notes = GetStringValue(jobData, "Notes", "notes");

                    var trackingEmail = GetStringValue(jobData, "TrackingEmail", "Tracking Email", "trackingemail");
                    var trackingMobile = GetStringValue(jobData, "TrackingMobile", "Tracking Mobile", "trackingmobile");
                    var podEmail = GetStringValue(jobData, "PODEmail", "POD Email", "podemail", "Email");
                    var podMobile = GetStringValue(jobData, "PODMobile", "POD Mobile", "podmobile", "Mobile");

                    var pickUpLatitude = GetStringValue(jobData, "PickUpLatitude", "Pickup Latitude", "pickuplatitude", "fromLat");
                    var pickUpLongitude = GetStringValue(jobData, "PickUpLongitude", "Pickup Longitude", "pickuplongitude", "fromLng");
                    var deliveryLatitude = GetStringValue(jobData, "DeliveryLatitude", "Delivery Latitude", "deliverylatitude", "toLat");
                    var deliveryLongitude = GetStringValue(jobData, "DeliveryLongitude", "Delivery Longitude", "deliverylongitude", "toLng");

                    var fromGeoType = GetIntValue(jobData, "FromGeoType", "fromGeoType");
                    var toGeoType = GetIntValue(jobData, "ToGeoType", "toGeoType");

                    var onHold = GetBoolValue(jobData, "OnHold", "On Hold", "onhold");
                    var nwDocJob = GetBoolValue(jobData, "NWDocJob", "NW Doc Job", "nwdocjob");
                    var wellingtonJob = GetBoolValue(jobData, "WellingtonJob", "Wellington Job", "wellingtonjob");
                    var prebookJob = GetBoolValue(jobData, "PrebookJob", "Prebook Job", "prebookjob");
                    var remoteJob = GetBoolValue(jobData, "RemoteJob", "Remote Job", "remotejob", "RemoteScreen");
                    var runName = GetStringValue(jobData, "RunName", "Run Name", "runname");

                    var okToLeave = GetBoolValue(jobData, "Ok_To_Leave", "OkToLeave", "DeliverToPrivateBusiness");
                    var deliverToLeaveId = GetIntValue(jobData, "Location", "DeliverToLeaveID");

                    var status = GetIntValue(jobData, "Status", "status");
                    var jobDone = GetBoolValue(jobData, "JobDone", "Job Done", "jobdone");
                    var complTime = StaffCellDateTime(jobData, !isNz, "ComplTime", "Complete Time", "compltime");
                    var podName = GetStringValue(jobData, "PODName", "POD Name", "podname");

                    var pickupTimeZone = GetTimeZoneCode(pickUpLatitude, pickUpLongitude);
                    var deliverByTimeZone = GetTimeZoneCode(deliveryLatitude, deliveryLongitude);

                    if (speedId is null or 0)
                    {
                        speedId = 1;
                    }

                    // A text Speed (TECO) only changes the outcome when it names
                    // a truck speed. Other text keeps today's default above.
                    int staffClientId = client.Id;
                    var rawSpeed = GetStringValue(jobData, "Speed", "SpeedId", "speed", "SpeedID");
                    List<ClientSpeed> staffSpeeds = null;
                    if (isNz && !string.IsNullOrWhiteSpace(rawSpeed) && !int.TryParse(rawSpeed, out _))
                    {
                        staffSpeeds = await ClientSpeedCatalog.LoadAsync(Context, staffClientId);
                        var named = ClientSpeedCatalog.Match(staffSpeeds, rawSpeed);
                        if (named?.TruckJobEntry == true)
                        {
                            speedId = named.Id;
                        }
                    }

                    if (truckSpeedIds.Contains(speedId.Value))
                    {
                        staffSpeeds ??= await ClientSpeedCatalog.LoadAsync(Context, staffClientId);
                        var refusal = TruckSpeedRefusal(speedId.Value, staffSpeeds);
                        if (refusal != null)
                        {
                            throw new Exception(refusal);
                        }

                        truckInputs.Add(new TruckRowInput
                        {
                            Job = new BulkImportJobCreateDto
                            {
                                JobNumber = jobNumber,
                                FromContact = contact,
                                FromCompany = fromCompany,
                                FromAddress = fromAddress,
                                FromSuburb = fromSuburb ?? fromCity,
                                FromPostCode = fromPostCode?.ToString(),
                                FromLatitude = pickUpLatitude,
                                FromLongitude = pickUpLongitude,
                                FromGeoType = fromGeoType,
                                ToCompany = toCompany,
                                ToAddress = toAddress,
                                ToSuburb = toSuburb ?? toCity,
                                ToPostCode = toPostCode?.ToString(),
                                ToLatitude = deliveryLatitude,
                                ToLongitude = deliveryLongitude,
                                ToGeoType = toGeoType,
                                ToContact = toContact,
                                ToContactPhone = toContactPhone,
                                Quantity = qty,
                                Length = GetDecimalValue(jobData, "Length", "length") ?? 0,
                                Width = GetDecimalValue(jobData, "Width", "width") ?? 0,
                                Height = GetDecimalValue(jobData, "Height", "height") ?? 0,
                                Weight = (decimal)(weight ?? 0),
                                TotalWeight = totalWeight,
                                PalletType = GetStringValue(jobData, "PalletType", "Pallet Type", "pallettype"),
                                TailLiftPickup = GetBoolValue(jobData, "TailLiftPickup", "Tail Lift PU", "tailliftpickup"),
                                TailLiftDropoff = GetBoolValue(jobData, "TailLiftDropoff", "Tail Lift DO", "tailliftdropoff"),
                                Residential = GetBoolValue(jobData, "Residential", "residential"),
                                DangerousGoods = GetBoolValue(jobData, "DangerousGoods", "Dangerous Goods", "dangerousgoods"),
                                DgClass = GetIntValue(jobData, "DGClass", "DG Class", "dgclass"),
                                DgDocument = GetBoolValue(jobData, "DGDocument", "DG Document", "dgdocument"),
                                TruckStart = GetStringValue(jobData, "TruckStart", "Truck Start", "truckstart"),
                                TruckHours = GetDoubleValue(jobData, "TruckHours", "Truck Hours", "truckhours"),
                                ClientRefA = clientRefA,
                                ClientRefB = clientRefB,
                                OurRef = ourRef,
                                Notes = notes,
                                TrackingEmail = trackingEmail,
                                TrackingMobile = trackingMobile,
                                Amount = amount,
                                OnHold = onHold,
                                NationwideDoc = nwDocJob
                            },
                            ClientId = staffClientId,
                            SpeedId = speedId.Value,
                            BookDateTime = bookDate.Date.Add((bookTime ?? TimeZoneUtility.GetTenantNow(_httpContextAccessor)).TimeOfDay),
                            Completed = jobDone == true,
                            PodName = podName,
                            CompletedTime = complTime,
                            OpId = opId,
                            LoggedInContactId = contactId,
                            CourierId = courierId,
                            PickupTimeZone = pickupTimeZone,
                            DeliverByTimeZone = deliverByTimeZone,
                            RowNo = truckInputs.Count
                        });
                        truckRowNumbers.Add((rowNumber, jobNumber));
                        continue;
                    }

                    // Read before the job is booked, so a bad value fails the row, not the job's items.
                    var itemQuantity = qty ?? 1;
                    var itemLength = GetDecimalValue(jobData, "Length", "length") ?? 0;
                    var itemWidth = GetDecimalValue(jobData, "Width", "width") ?? 0;
                    var itemHeight = GetDecimalValue(jobData, "Height", "height") ?? 0;
                    var rowWeight = P2PItemCalculator.RowWeight((decimal)(weight ?? 0), totalWeight, qty);
                    var itemWeight = rowWeight.PerPallet;
                    // A speed of 4+ digits is a schedule booking, which keeps the file's raw weight.
                    var scheduleBooking = speedId.Value.ToString().Length > 3;

                    // ToAddress includes CompanyName prefix like Despatch_Root does
                    var fullToAddress = !string.IsNullOrEmpty(toCompany)
                        ? $"{toCompany}, {toAddress}"
                        : toAddress;

                    if (isNz)
                    {
                    await Context.Procedures.INT_stpJob_BulkInsertAsync(
                        jobNumber: jobNumber,
                        bookDate: bookDate.Date,
                        // NULL when the row didn't supply a booking time. The
                        // 1900-01-01 sentinel silently drifts from legacy which
                        // passes NULL and lets the SP's own defaults kick in.
                        bookTime: bookTime,
                        clientID: client.Id,
                        clientCode: client.Code,
                        contact: contact ?? string.Empty,
                        amount: amount,
                        speed: speedId.Value,
                        fromAddress: fromAddress ?? string.Empty,
                        fromSuburb: fromSuburb ?? fromCity ?? string.Empty,
                        toAddress: fullToAddress ?? string.Empty,
                        toSuburb: toSuburb ?? toCity ?? string.Empty,
                        toContact: toContact ?? string.Empty,
                        toContactPhone: toContactPhone ?? string.Empty,
                        size: (short?)(size ?? 2),
                        qty: qty ?? 1,
                        // A row with no usable weight still sends what it sent (NULL for an empty cell).
                        weight: rowWeight.Total > 0 ? (double)rowWeight.Total : weight,
                        courierID: courierId,
                        clientRefa: clientRefA ?? string.Empty,
                        clientRefb: clientRefB ?? string.Empty,
                        ourRef: ourRef ?? string.Empty,
                        deliverToPrivateBusiness: okToLeave ?? false,
                        deliverToLeaveID: deliverToLeaveId,
                        notes: notes ?? string.Empty,
                        remoteJob: remoteJob ?? false,
                        trackingEmail: trackingEmail ?? string.Empty,
                        trackingMobile: trackingMobile ?? string.Empty,
                        proofOfDeliveryMobile: podMobile ?? toContactPhone ?? string.Empty,
                        proofOfDeliveryEmail: podEmail ?? trackingEmail ?? string.Empty,
                        // Lat/Lng SP params are nvarchar but INSERT into tucJob's
                        // decimal columns; SQL implicitly casts and blows up on
                        // empty string with SQL 8114 "Error converting data type
                        // nvarchar to numeric". Coerce whitespace/empty to null
                        // so the wrapper sends DBNull and the destination decimal
                        // column stays NULL.
                        pickUpLatitude: string.IsNullOrWhiteSpace(pickUpLatitude) ? null : pickUpLatitude,
                        pickUpLongitude: string.IsNullOrWhiteSpace(pickUpLongitude) ? null : pickUpLongitude,
                        deliveryLatitude: string.IsNullOrWhiteSpace(deliveryLatitude) ? null : deliveryLatitude,
                        deliveryLongitude: string.IsNullOrWhiteSpace(deliveryLongitude) ? null : deliveryLongitude,
                        prebookJob: prebookJob ?? false,
                        onHold: onHold ?? false,
                        wellingtonJob: wellingtonJob ?? false,
                        nWDocJob: nwDocJob ?? false,
                        runName: runName,
                        fromGeoType: fromGeoType,
                        toGeoType: toGeoType,
                        pODName: podName,
                        status: status ?? 1,
                        complTime: complTime,
                        jobDone: jobDone ?? false,
                        sourceID: 3,
                        fromCompany: fromCompany ?? string.Empty,
                        fromExtra: string.Empty,
                        fromStreet: fromAddress ?? string.Empty,
                        fromPostCode: fromPostCode,
                        toCompany: toCompany ?? string.Empty,
                        toExtra: string.Empty,
                        toStreet: toAddress ?? string.Empty,
                        toPostCode: toPostCode,
                        pickupTimeZone: pickupTimeZone,
                        deliverByTimeZone: deliverByTimeZone,
                        opID: opId
                    );

                    successCount++;
                    Log.Information("({RequestMessageId}) [StaffImport] Row {RowNumber}: Successfully created NZ job {JobNumber}", request.MessageId, rowNumber, jobNumber);

                    // Look up the created job ID for notes and job items.
                    // UC #1194: the job is committed; a failure from here is a warning, not a failed row.
                    var staffTucJobId = 0;
                    AddIfWarning(response.Warnings, await RunAfterBookingAsync(jobNumber, "its delivery note and items were not saved", async () =>
                        staffTucJobId = await Context.TucJobs
                            .Where(j => j.UcjbNumber == jobNumber)
                            .OrderByDescending(j => j.UcjbId)
                            .Select(j => j.UcjbId)
                            .FirstOrDefaultAsync()));

                    if (!string.IsNullOrWhiteSpace(notes) && staffTucJobId > 0)
                    {
                        AddIfWarning(response.Warnings, await RunAfterBookingAsync(jobNumber, "the delivery note was not saved",
                            () => InsertJobDeliveryNote(staffTucJobId, notes, contactId)));
                    }

                    if (staffTucJobId > 0)
                    {
                        itemJobs.Add(new P2PItemJob(staffTucJobId, jobNumber.Trim(), itemQuantity, itemLength, itemWidth, itemHeight, itemWeight));
                    }
                    }
                    else
                    {
                        // US branch - ported from BulkImportHyper BulkService.cs:4391-4516.
                        // Uses DD_stpJob_InsertExceleratorAsync (91-param variant); returns
                        // the JobID via output parameter (no post-lookup like NZ). Item
                        // inserts and delivery-note insert mirror the NZ path.
                        int? vehicleSizeId;
                        if (isUs)
                        {
                            // UC-1171: same rule as the factory. Each row names its own client, so the
                            // vehicle list and contact default are read once per client. A Vehicle cell
                            // naming no vehicle of this client fails the row; with no vehicles at all the
                            // row books with no vehicle, as the factory does.
                            var usClientId = (int)client.Id;
                            if (!usVehicleChoices.TryGetValue(usClientId, out var usChoice))
                            {
                                usChoice = await LoadUsVehicleChoiceAsync(usClientId, contactId);
                                usVehicleChoices[usClientId] = usChoice;
                            }

                            var pick = BulkVehicleDefault.Pick(usChoice.Sizes,
                                GetStringValue(jobData, "Vehicle", "VehicleSize", "Vehicle Size", "Vehicle Type"), usChoice.ContactDefault);
                            if (pick.IsRefused)
                            {
                                throw new Exception(pick.Error);
                            }

                            vehicleSizeId = pick.VehicleSizeId;
                        }
                        else if (isAu)
                        {
                            var vehicle = BulkVehicleResolver.Resolve(
                                staffVehicles, GetStringValue(jobData, "Vehicle", "vehicle", "VehicleSize", "Size", "size"));
                            if (!vehicle.IsMatch)
                            {
                                throw new Exception(vehicle.Error);
                            }

                            vehicleSizeId = vehicle.VehicleSizeId!.Value;
                        }
                        else
                        {
                            // Neither US nor AU (no or an unknown CountryCode claim): the legacy 2, as before UC-1171.
                            vehicleSizeId = 2;
                        }

                        var auPrice = NoFixedPrice;
                        if (isAu && !scheduleBooking)
                        {
                            auPrice = await ResolveAuFixedPriceAsync(new AuFixedPriceRow(
                                (int)client.Id, speedId.Value, vehicleSizeId!.Value, amount, baseAmount, fuelAmount, driverPayCell,
                                pickUpLatitude, pickUpLongitude, fromState, fromZipCode ?? fromPostCode,
                                deliveryLatitude, deliveryLongitude, toState, toZipCode ?? toPostCode,
                                qty ?? 1, itemWeight, itemLength, itemWidth, itemHeight,
                                bookTime ?? TimeZoneUtility.GetTenantNow(_httpContextAccessor)));
                            if (auPrice.Error != null)
                            {
                                throw new Exception(auPrice.Error);
                            }
                        }

                        var jobIdParam = new OutputParameter<int?>();
                        var messageParam = new OutputParameter<string>();

                        var fullFromAddress = string.IsNullOrEmpty(fromCompany)
                            ? fromAddress
                            : $"{fromCompany}, {fromAddress}";

                        // A P2P job books for the row's BookDate. With no BookDate on the row
                        // the row's time still goes as is and the SP picks the day.
                        var p2pBookTime = rowBookDate.HasValue
                            ? bookDate.Date.Add((bookTime ?? TimeZoneUtility.GetTenantNow(_httpContextAccessor)).TimeOfDay)
                            : bookTime;

                        await Context.Procedures.DD_stpJob_InsertExceleratorAsync(
                            bookedBy: contact ?? string.Empty,
                            fromAddress: fullFromAddress ?? string.Empty,
                            fromStreet: fromAddress ?? string.Empty,
                            fromBuilding: string.Empty,
                            fromCompany: fromCompany ?? string.Empty,
                            fromCity: fromCity ?? string.Empty,
                            fromState: fromState ?? string.Empty,
                            fromZipCode: fromZipCode ?? fromPostCode,
                            speed: string.Empty,
                            speedID: speedId,
                            toAddress: fullToAddress ?? string.Empty,
                            toStreet: toAddress ?? string.Empty,
                            toBuilding: string.Empty,
                            toCompany: toCompany ?? string.Empty,
                            toCity: toCity ?? string.Empty,
                            toState: toState ?? string.Empty,
                            toZipCode: toZipCode ?? toPostCode,
                            toAddressType: null,
                            referenceA: clientRefA ?? string.Empty,
                            referenceB: clientRefB ?? string.Empty,
                            vehicleSizeID: vehicleSizeId,
                            totalWeight: scheduleBooking ? (weight ?? 0).ToString() : rowWeight.Total.ToString(System.Globalization.CultureInfo.InvariantCulture),
                            totalDistance: "0",
                            @return: "0",
                            courierNotes: string.Empty,
                            clientNotes: notes ?? string.Empty,
                            // UC #1194: NULL, not '' (the SP writes a note row for any non-NULL value).
                            pickupNotes: null,
                            deliveryNotes: null,
                            fromContactName: contact ?? string.Empty,
                            fromPhoneNumber: string.Empty,
                            toContactName: toContact ?? string.Empty,
                            toPhoneNumber: toContactPhone ?? string.Empty,
                            type: "1",
                            pickUpFrom: "1",
                            quantity: (qty ?? 1).ToString(),
                            leaveNotHome: "Signature Required",
                            jobNotificationType: null,
                            jobNotificationEmail: trackingEmail ?? string.Empty,
                            jobNotificationMobile: trackingMobile ?? string.Empty,
                            toAddressCode: string.Empty,
                            fromAddressCode: string.Empty,
                            clientID: client.Id,
                            // Schedule speeds: NULL when the row didn't supply a booking time -
                            // matches legacy WS_stpJob_Insert semantics.
                            time: scheduleBooking ? bookTime : p2pBookTime,
                            hold: onHold ?? false,
                            fixedAmount: auPrice.Price?.Total ?? (amount > 0 ? amount : (decimal?)null),
                            agentAmount: null,
                            agentCourierID: courierId,
                            fuelSurchargeAmount: null,
                            ourRef: ourRef ?? string.Empty,
                            // '' fails converting to tucJob's decimal columns (SQL 8114), same as NZ above.
                            pickUpLatitude: string.IsNullOrWhiteSpace(pickUpLatitude) ? null : pickUpLatitude,
                            pickUpLongitude: string.IsNullOrWhiteSpace(pickUpLongitude) ? null : pickUpLongitude,
                            deliveryLatitude: string.IsNullOrWhiteSpace(deliveryLatitude) ? null : deliveryLatitude,
                            deliveryLongitude: string.IsNullOrWhiteSpace(deliveryLongitude) ? null : deliveryLongitude,
                            pickup: null,
                            dropoff: null,
                            privateRes: null,
                            truckStartTime: null,
                            truckHours: null,
                            jobNumber: jobNumber,
                            storageState: null,
                            deliveryState: null,
                            sourceId: 3,
                            totalPallets: 0,
                            extraStopOffs: 0,
                            dryIceWeight: 0,
                            cubic: scheduleBooking ? 0 : P2PItemCalculator.JobCubic(itemLength, itemWidth, itemHeight, qty, null, isNz: false),
                            pickupWaitTime: 0,
                            deliveryWaitTime: 0,
                            dGClass: null,
                            dGDocs: false,
                            loggedInContactId: contactId,
                            accessorialChargeGroupId: null,
                            deliverByDateTime: null,
                            pickupTimeZone: pickupTimeZone,
                            deliverByTimeZone: deliverByTimeZone,
                            recurringName: string.Empty,
                            recurringDays: string.Empty,
                            recurringFrequency: string.Empty,
                            recurringHoliday: null,
                            recurringInitialDays: null,
                            // Use tenant-adjusted wall clock so the SP's audit
                            // ComplTime lines up with the tenant's local day
                            // even when the host runs in a different region.
                            // Sibling call sites (JobFactory) use the same
                            // helper.
                            tenantCurrentTime: TimeZoneUtility.GetTenantNow(_httpContextAccessor),
                            dimensionsType: null,
                            cubicList: string.Empty,
                            weightList: string.Empty,
                            barcodeList: string.Empty,
                            forceTucJobPush: false,
                            jobBookingID: 0,
                            // NULL when the row didn't supply a booking time. The
                            // 1900-01-01 sentinel silently drifts from legacy which
                            // passes NULL and lets downstream defaults kick in.
                            pickupReadyDateTime: bookTime,
                            jobID: jobIdParam,
                            message: messageParam
                        );

                        // The proc's validation exit returns with no job and no error, only
                        // @Message. Thrown so the row catch below reports it as failed.
                        if (!jobIdParam.Value.HasValue || jobIdParam.Value.Value <= 0)
                        {
                            throw new Exception(string.IsNullOrWhiteSpace(messageParam.Value)
                                ? "Stored procedure returned a failure status with no error message."
                                : messageParam.Value);
                        }

                        if (auPrice.Breakdown != null)
                        {
                            var breakdownWarning = await ApplyAuFixedPriceBreakdownAsync(jobIdParam.Value.Value, jobNumber, auPrice.Breakdown);
                            if (breakdownWarning != null)
                            {
                                response.Messages.Add(new MessageDto { Message = breakdownWarning });
                            }
                        }

                        successCount++;
                        Log.Information("({RequestMessageId}) [StaffImport] Row {RowNumber}: Successfully created US job {JobNumber}", request.MessageId, rowNumber, jobNumber);

                        if (!string.IsNullOrWhiteSpace(notes))
                        {
                            // UC #1194: the job is committed; a failed note is a warning, not a failed row.
                            AddIfWarning(response.Warnings, await RunAfterBookingAsync(jobNumber, "the delivery note was not saved",
                                () => InsertJobDeliveryNote(jobIdParam.Value.Value, notes, contactId)));
                        }

                        // A speed of 4+ digits is a schedule booking: the proc returns a
                        // tblBulkJob id, not a tucJob id, so its items stay on the bulk
                        // proc. Same split as the booking page (JobRepository.cs:4861).
                        // UC #1194: the items go in after the booking, so a failure here is a
                        // warning too, not a failed row.
                        if (scheduleBooking)
                        {
                            AddIfWarning(response.Warnings, await RunAfterBookingAsync(jobNumber, "not all of its items were saved", async () =>
                            {
                                for (var qi = 0; qi < itemQuantity; qi++)
                                {
                                    await Context.Procedures.NET_stpBulkJobItems_InsertAsync(
                                        jobIdParam.Value.Value, qi, 1, weight, null, null, null,
                                        null, null, null, null, null,
                                        notes, null, $"{jobNumber}-{qi + 1}");
                                }
                            }));
                        }
                        else
                        {
                            itemJobs.Add(new P2PItemJob(jobIdParam.Value.Value, jobNumber.Trim(), itemQuantity, itemLength, itemWidth, itemHeight, itemWeight));
                        }
                    }
                }
                catch (Exception ex)
                {
                    var jobNumber = GetStringValue(jobData, "JobNumber", "Job Number", "jobnumber") ?? $"Row {rowNumber}";
                    Log.Error(ex, "({RequestMessageId}) [StaffImport] Error processing row {RowNumber} (Job: {JobNumber}): {ExMessage}", request.MessageId, rowNumber, jobNumber, ex.Message);
                    response.FailedJobs.Add(new FailedJobDto
                    {
                        RowNumber = rowNumber,
                        JobNumber = jobNumber,
                        Error = ex.Message
                    });
                }
            }

            foreach (var warning in await InsertP2PItems(itemJobs))
                response.Messages.Add(new MessageDto { Message = warning });

            if (truckInputs.Count > 0)
            {
                var truck = await RunTruckRows(truckInputs, request.MessageId);
                successCount += truck.Created;
                foreach (var (rowNo, error) in truck.Failed)
                {
                    response.FailedJobs.Add(new FailedJobDto
                    {
                        RowNumber = truckRowNumbers[rowNo].RowNumber,
                        JobNumber = truckRowNumbers[rowNo].JobNumber,
                        Error = error
                    });
                }
                foreach (var warning in truck.Warnings)
                    response.Messages.Add(new MessageDto { Message = warning });
            }

            response.SuccessCount = successCount;
            response.FailedCount = response.FailedJobs.Count;
            response.Success = successCount > 0;

            if (response.FailedJobs.Count != 0)
            {
                response.Messages.Add(new MessageDto { Message = $"Import completed with {response.FailedCount} failed jobs out of {rowNumber} total." });
            }
            else
            {
                response.Messages.Add(new MessageDto { Message = $"Successfully imported {successCount} jobs." });
            }

            Log.Information("({RequestMessageId})({ContactId}) [StaffImport] Completed - Success: {SuccessCount}, Failed: {ResponseFailedCount}", request.MessageId, contactId, successCount, response.FailedCount);
            return response;
        }
        catch (Exception ex)
        {
            Log.Error(ex, "({RequestMessageId})({ContactId}) [StaffImport] Fatal error: {ExMessage}", request.MessageId, contactId, ex.Message);
            response.Messages.Add(new MessageDto { Message = $"Import failed: {ex.Message}" });
            return response;
        }
    }

    // A file can carry two of these columns, so the first with a value wins and a
    // blank ClientRefA cell does not hide a filled Ref A one.
    private string StaffReference(Dictionary<string, object> jobData, params string[] columns) =>
        columns.Select(column => GetStringValue(jobData, column)).FirstOrDefault(value => !string.IsNullOrEmpty(value))
            ?? GetStringValue(jobData, columns);

    // UC #881. Staff Import cell readers on the shared BulkImportDateParser.
    // A cell already typed as DateTime (an in-process caller) is taken as is.
    // A non-blank cell that cannot be read throws, so the row catch reports
    // it and the rest of the file still books.
    private DateTime? StaffCellDate(Dictionary<string, object> data, bool isUs, string refusal, params string[] keys)
    {
        var cell = StaffCell(data, keys);
        if (cell is DateTime dt)
        {
            return dt.Date;
        }

        var text = cell?.ToString();
        if (string.IsNullOrWhiteSpace(text))
        {
            return null;
        }

        return BulkImportDateParser.ParseDate(text, isUs) ?? throw new Exception(refusal);
    }

    // A typed DateTime keeps its own date, as it always has (the US schedule
    // path sends it unchanged). A text time books on the row's date.
    private DateTime? StaffCellBookTime(Dictionary<string, object> data, DateTime bookDate, string refusal, params string[] keys)
    {
        var cell = StaffCell(data, keys);
        if (cell is DateTime dt)
        {
            return dt;
        }

        var text = cell?.ToString();
        if (string.IsNullOrWhiteSpace(text))
        {
            return null;
        }

        var time = BulkImportDateParser.ParseTime(text) ?? throw new Exception(refusal);
        return bookDate.Date.Add(time);
    }

    // Completed time: a date with an optional time. Unreadable stays null, as
    // it did with TryParse, and the existing fallback applies.
    private DateTime? StaffCellDateTime(Dictionary<string, object> data, bool isUs, params string[] keys)
    {
        var cell = StaffCell(data, keys);
        if (cell is DateTime dt)
        {
            return dt;
        }

        var text = cell?.ToString()?.Trim();
        var date = BulkImportDateParser.ParseDate(text, isUs);
        if (date == null)
        {
            return null;
        }

        var space = text!.IndexOf(' ');
        var time = BulkImportDateParser.ParseTime(text.Contains('T') ? text : space > 0 ? text[(space + 1)..] : null);
        return time.HasValue ? date.Value.Add(time.Value) : date;
    }

    private static object? StaffCell(Dictionary<string, object> data, string[] keys)
    {
        foreach (var key in keys)
        {
            if (data.TryGetValue(key, out var value) && value != null)
            {
                return value;
            }

            var found = data.Keys.FirstOrDefault(k => k.Equals(key, StringComparison.OrdinalIgnoreCase));
            if (found != null && data[found] != null)
            {
                return data[found];
            }
        }
        return null;
    }

    // Note: GetStringValue / GetIntValue / GetDecimalValue / GetDoubleValue /
    // GetBoolValue live on the BulkImportServiceV2 partial in
    // BulkImportServiceV2.cs (they were added there ahead of this port for
    // future dictionary-shaped payloads). Reusing rather than duplicating.
}
