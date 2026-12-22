// Part 2 of 3 of the BulkService port. Contains the Import dispatcher, the
// per-tenant ProcessOnDemandJobs / ProcessRoutedJobs flows, Steve's 4-step
// origin precedence, per-tenant SP call sites, geocoding helpers, and the
// StaffImport batch loader. See BulkImportServiceV2.cs for the shared
// constructor + fields.
//
// DEVIATIONS FROM SOURCE
//   - DD_stpJob_InsertExceleratorAsync call sites now pass forceTucJobPush,
//     jobBookingID, pickupReadyDateTime (91-param SP shape). Defaults follow
//     the plan: forceTucJobPush = false, jobBookingID = 0, pickupReadyDateTime
//     = @Time (mirror the pickup time).
//   - `dynamic client` retained verbatim - the ported code depends on the
//     late-bound property shape the anonymous type produces. Kept the
//     same to minimise diff risk.
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.BulkImport.Address;
using RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;
using RoutedOperations.Core.Application.Dtos.BulkImport.Common;
using RoutedOperations.Core.Application.Services.Courier;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Core.Domain.Models;
using Serilog;
using System.Globalization;

namespace RoutedOperations.Core.Application.Services.BulkImport;

public partial class BulkImportServiceV2
{
    // ---- Import (main workflow dispatcher) --------------------------------

    public async Task<BulkImportResponse> Import(int contactId, BulkImportRequest request)
    {
        var response = new BulkImportResponse(request.MessageId);

        PrepareImportRequest(contactId, request);
        var client = await LoadImportClient(contactId, request);

        if (string.Equals(request.JobType, "ondemand", StringComparison.OrdinalIgnoreCase))
        {
            return await ProcessOnDemandJobs(contactId, request, response, client);
        }
        else
        {
            return await ProcessRoutedJobs(contactId, request, response, client);
        }
    }

    // Shared with PreviewTruckRows, so a preview sees the request /import would.
    private void PrepareImportRequest(int contactId, BulkImportRequest request)
    {
        if (request.BookDate.Kind == DateTimeKind.Utc)
        {
            request.BookDate = TimeZoneUtility.ConvertToTenantTime(request.BookDate, _httpContextAccessor);
            Log.Information("({RequestMessageId})({ContactId}) [Import] Converted BookDate from UTC to tenant timezone: {RequestBookDate:yyyy-MM-dd HH:mm:ss}", request.MessageId, contactId, request.BookDate);
        }

        var jobsWithCourierPercentageOverrides = request.Jobs?.Where(j => j.CourierPercentageOverride.HasValue).ToList();
        if (jobsWithCourierPercentageOverrides?.Any() ?? false)
        {
            foreach (var j in jobsWithCourierPercentageOverrides)
            {
                j.CourierPercentageOverride = Math.Round(j.CourierPercentageOverride.Value, 4, MidpointRounding.AwayFromZero);
            }
        }

        StripImportCommercialFields(request);
    }

    // Virtual only so the SQLite rollback test can supply the client: SQLite
    // cannot translate the correlated Speed / Schedule sub-selects (SQL APPLY).
    protected virtual async Task<dynamic?> LoadImportClient(int contactId, BulkImportRequest request)
    {
        // The submitted schedule must be one this client can book: the same
        // rule the wizard picker uses (BookableSchedules). A schedule the
        // client cannot book loads as null, so routed refuses it with
        // "Invalid schedule." and on-demand ignores it, as it always did for
        // another client's legacy row. Before 2026-12-01 this was the legacy
        // "ClientId IS NULL or this client" filter, which let a stale tab or
        // an API call book EFW on Hub Group's schedule.
        var scheduleBookable = request.ScheduleId.HasValue
            && (await BookableSchedules.LoadAsync(Context, request.ClientId))
                .Any(s => s.BulkRunScheduleId == request.ScheduleId.Value);

        // Staff (ClientTypeId 4/5) may import for any active client; anyone
        // else only for an active client they are linked to (IBulkClientScope).
        return await Context.TucClients
            .Where(c => c.UcclId == request.ClientId)
            .Where(_scope.CanActFor(contactId))
            .Select(c => new
            {
                Id = c.UcclId,
                Code = c.UcclCode,
                Name = c.UcclName,
                c.JobPrefix,
                c.UcclAddress,
                c.UcclSuburbId,
                UcclSuburbName = c.UcclSuburb != null ? c.UcclSuburb.UcsuName : null,
                c.UcclPostCode,
                c.Latitude,
                c.Longitude,
                Speed = Context.TucJobTypes
                    .Where(s => s.UcjtId == request.SpeedId)
                    .Select(s => new
                    {
                        s.UcjtId,
                        s.SystemName,
                        s.ZoneRated
                    })
                    .FirstOrDefault(),
                Schedule = scheduleBookable
                    ? Context.TblBulkRunSchedules
                        .Select(s => new
                        {
                            s.BulkRunScheduleId,
                            s.StartTime,
                            s.CutoffHours,
                            s.ClientId,
                            s.SpeedId,
                            s.RegionNavigation.FromCompany,
                            s.RegionNavigation.FromAddress,
                            s.RegionNavigation.FromSuburb,
                            s.RegionNavigation.FromPostCode,
                            s.RegionNavigation.PickupLatitude,
                            s.RegionNavigation.PickupLongitude
                        })
                        .FirstOrDefault(s => s.BulkRunScheduleId == request.ScheduleId)
                    : null,
                CreatBulkHomeDeliveryPickupJob = c.CreateBulkHomeDeliveryPickup ?? false,
                c.ContentsUnknownForBulkJobs
            })
            .FirstOrDefaultAsync();
    }

    // Non-staff are always rated: their uploaded Amount, courier percentage
    // and courier are dropped before anything reads them. With Amount null
    // the routed path rates in PriceAndSplitJobsAndReturnKmRatedJobs, the NZ
    // on-demand INT_stpJob_BulkInsert rates when @Amount is 0 (its
    // "IF ISNULL(@Amount,0) = 0" branch), and the US one gets a null
    // @FixedAmount. The routed km second pass re-rates too (see
    // ProcessRoutedJobs). Customer pricing = the client's rates, else the
    // defaults (Steve 2026-09-30).
    //
    // The courier on Import as Completed is its own switch
    // (MayChooseCourierOnCompletedImport) because that decision is still open
    // with Steve.
    private void StripImportCommercialFields(BulkImportRequest request)
    {
        if (request.Jobs == null)
        {
            return;
        }

        var maySetCommercial = _scope.MaySetCommercialFields;
        var mayChooseCourier = request.ImportAsCompleted
            ? _scope.MayChooseCourierOnCompletedImport
            : maySetCommercial;

        foreach (var j in request.Jobs)
        {
            if (!maySetCommercial)
            {
                j.Amount = null;
                j.Base = null;
                j.Fuel = null;
                j.DriverPay = null;
                j.CourierPercentageOverride = null;
            }
            if (!mayChooseCourier)
            {
                j.CourierCode = null;
                j.CourierId = null;
            }
        }
    }

    // Why an on-demand request cannot run at all, or null. Shared with
    // PreviewTruckRows so the preview refuses exactly what /import refuses.
    private string? OnDemandRefusal(int contactId, BulkImportRequest request, dynamic? client)
    {
        if (client == null)
        {
            return "Invalid client.";
        }

        var tenantNow = TimeZoneUtility.GetTenantNow(_httpContextAccessor);
        Log.Information("({RequestMessageId})({ContactId}) [Schedule] Validating BookDate for on-demand job. TenantNow: {TenantNow:yyyy-MM-dd HH:mm:ss}, BookDate: {RequestBookDate:yyyy-MM-dd HH:mm:ss}", request.MessageId, contactId, tenantNow, request.BookDate);

        // Only when some row books on the defaults-step value (#881); rows with
        // their own date are checked one by one in SplitOutBookDateRefusals.
        if (UsesBatchBookDate(request, BooksOnSchedule(request, client)) && request.BookDate < tenantNow)
        {
            Log.Warning("({RequestMessageId})({ContactId}) [Schedule] BookDate is in the past. TenantNow: {TenantNow:yyyy-MM-dd HH:mm:ss}, BookDate: {RequestBookDate:yyyy-MM-dd HH:mm:ss}", request.MessageId, contactId, tenantNow, request.BookDate);
            return "Book date must be in the future.";
        }

        // UC #881. An NZ file where every row names its own Speed never uses the
        // batch speed, so the wizard sends 0. SplitTruckRows checks each row's
        // speed against the client instead.
        if (request.SpeedId == 0 && IsNzTenant()
            && request.Jobs != null && request.Jobs.Any()
            && request.Jobs.All(j => j.SpeedId.HasValue || !string.IsNullOrWhiteSpace(j.Speed)))
        {
            return null;
        }

        // MVP: wizard omits SpeedId (sends 0) and defers to the client's default.
        // Server coerces to client.Speed.UcjtId when request.SpeedId == 0.
        if (request.SpeedId == 0 && client.Speed?.UcjtId is int defaultSpeedId)
        {
            request.SpeedId = defaultSpeedId;
        }

        if (client.Speed?.UcjtId != request.SpeedId)
        {
            return "Invalid speed.";
        }

        return null;
    }

    // tblBulkJob.ClientCode holds up to TblBulkJob.ClientCodeMaxLength
    // characters. tucClient.ucclCode has the same limit today, so this only
    // fires if the client column is widened later. tucJob keeps the first 5
    // characters, as it always has (tucJob.ucjbClientCode stays varchar(5);
    // the procs that copy the code into tucJob truncate it to 5).
    public static string? ClientCodeTooLongRefusal(string? clientCode) =>
        clientCode != null && clientCode.Length > TblBulkJob.ClientCodeMaxLength
            ? $"Client code {clientCode} is longer than {TblBulkJob.ClientCodeMaxLength} characters, so bulk import cannot save it. Shorten the client code and try again."
            : null;

    // The same book time the P2P loop rates with.
    private static DateTime TruckBookTime(BulkImportRequest request, dynamic client)
    {
        return request.ScheduleId.HasValue && client.Schedule != null
            ? DateTime.SpecifyKind(request.BookDate.Date.AddTicks(client.Schedule.StartTime.Ticks), request.BookDate.Kind)
            : request.BookDate;
    }

    // UC #881. A scheduled on-demand import books at the schedule's start time,
    // so the row's own date and time do not apply; one date per upload, as routed.
    private static bool BooksOnSchedule(BulkImportRequest request, dynamic? client) =>
        request.ScheduleId.HasValue && client?.Schedule != null;

    // UC #881. True when some row has neither a Book Date nor a Book Time, so it
    // books on the defaults-step value and that value must pass the batch checks.
    // A row with only one half is checked as a whole by RowBookDate.
    internal static bool UsesBatchBookDate(BulkImportRequest request, bool onSchedule) =>
        onSchedule
        || request.Jobs == null
        || !request.Jobs.Any()
        || request.Jobs.Any(j => string.IsNullOrWhiteSpace(j.BookDate) && string.IsNullOrWhiteSpace(j.BookTime));

    // UC #881. Resolves each on-demand row's own Book Date / Book Time onto
    // ResolvedBookDateTime and takes out the rows that cannot book (unreadable,
    // in the past, more than 30 days ahead), the same way the reference check
    // does. Runs before job numbers are assigned so a refused row uses none.
    private List<BulkImportJobCreateDto> SplitOutBookDateRefusals(BulkImportRequest request, dynamic? client)
    {
        var refused = new List<BulkImportJobCreateDto>();
        if (request.Jobs == null || BooksOnSchedule(request, client))
        {
            return refused;
        }

        var tenantNow = TimeZoneUtility.GetTenantNow(_httpContextAccessor);
        var isUs = IsUsTenant();
        var kept = new List<BulkImportJobCreateDto>();
        foreach (var job in request.Jobs)
        {
            var resolved = RowBookDate.Resolve(job.BookDate, job.BookTime, request.BookDate, isUs, tenantNow);
            if (resolved.Error != null)
            {
                job.ErrorMessage = resolved.Error;
                job.TruckRejected = true;
                refused.Add(job);
                continue;
            }
            job.ResolvedBookDateTime = resolved.BookDateTime.HasValue
                ? DateTime.SpecifyKind(resolved.BookDateTime.Value, request.BookDate.Kind)
                : null;
            kept.Add(job);
        }
        request.Jobs = kept;
        return refused;
    }

    // M4d. Takes out rows whose courier code matches only a Client Driver this
    // client may not use (it may use its own when it is the type-7 account).
    // Runs before the truck split, so truck rows are covered too.
    private async Task<List<BulkImportJobCreateDto>> SplitOutClientDriverRefusals(BulkImportRequest request)
    {
        var refused = new List<BulkImportJobCreateDto>();
        if (request.Jobs == null)
        {
            return refused;
        }

        var refusedCodes = await Context.RefusedCourierCodesAsync(request.ClientId, request.Jobs.Select(j => j.CourierCode));
        if (refusedCodes.Count == 0)
        {
            return refused;
        }

        var kept = new List<BulkImportJobCreateDto>();
        foreach (var job in request.Jobs)
        {
            if (!string.IsNullOrWhiteSpace(job.CourierCode) && refusedCodes.Contains(job.CourierCode.Trim().ToUpperInvariant()))
            {
                job.ErrorMessage = CourierCandidateFilter.RefusalMessage;
                job.TruckRejected = true;
                refused.Add(job);
                continue;
            }
            kept.Add(job);
        }
        request.Jobs = kept;
        return refused;
    }

    // AU rows name their vehicle. A row whose vehicle is blank or unknown is refused here, as the
    // client-driver rows are, and the rest still import.
    // UC-1171: US rows take the file's vehicle, else the booking page's default; only a Vehicle cell
    // that names no vehicle of this client is refused.
    private async Task<List<BulkImportJobCreateDto>> SplitOutVehicleRefusals(int contactId, BulkImportRequest request)
    {
        var refused = new List<BulkImportJobCreateDto>();
        if (request.Jobs == null)
        {
            return refused;
        }

        if (IsUsTenant())
        {
            var (usSizes, contactDefault) = await LoadUsVehicleChoiceAsync(request.ClientId, contactId);
            var usKept = new List<BulkImportJobCreateDto>();
            foreach (var job in request.Jobs)
            {
                var pick = BulkVehicleDefault.Pick(usSizes, job.Vehicle, contactDefault);
                job.VehicleSizeId = pick.VehicleSizeId;
                if (!pick.IsRefused)
                {
                    usKept.Add(job);
                    continue;
                }

                job.ErrorMessage = pick.Error;
                job.TruckRejected = true;
                refused.Add(job);
            }
            request.Jobs = usKept;
            return refused;
        }

        if (!IsAuTenant())
        {
            return refused;
        }

        var sizes = await Context.VehicleSizes
            .Select(v => new BulkVehicle(v.VehicleSizeId, v.VehicleName))
            .ToListAsync();
        var kept = new List<BulkImportJobCreateDto>();
        foreach (var job in request.Jobs)
        {
            var vehicle = BulkVehicleResolver.Resolve(sizes, job.Vehicle);
            if (vehicle.IsMatch)
            {
                job.VehicleSizeId = vehicle.VehicleSizeId;
                kept.Add(job);
                continue;
            }

            job.ErrorMessage = vehicle.Error;
            job.TruckRejected = true;
            refused.Add(job);
        }
        request.Jobs = kept;
        return refused;
    }

    // ---- ProcessOnDemandJobs (all-tenant, per-job SP loop) ----------------

    private async Task<BulkImportResponse> ProcessOnDemandJobs(int contactId, BulkImportRequest request, BulkImportResponse response, dynamic client)
    {
        string? refused = OnDemandRefusal(contactId, request, client);
        if (refused != null)
        {
            return BulkImportResponseUtility.AddMessageAndReturnResponse(response, refused);
        }

        // Before job numbers are assigned, so a refused row uses none, and before
        // the truck split, because INT_stpJob_BulkInsert has no reference check.
        List<BulkImportJobCreateDto> refusedByDate = SplitOutBookDateRefusals(request, client);
        var refusedByReference = refusedByDate.Concat(await SplitOutReferenceRefusals(request))
            .Concat(await SplitOutClientDriverRefusals(request)).Concat(await SplitOutVehicleRefusals(contactId, request)).ToList();
        // M4d: per-row courier lookups below only resolve couriers this client may use.
        var ownClientDriverAgentId = await Context.OwnClientDriverAgentIdAsync(request.ClientId);

        string podName = null;
        int? opId = null;
        var contactInfo = await Context.TucClientContacts
            .Where(c => c.UcctId == contactId)
            .Select(c => new { c.UcctFirstname, c.UcctSurname, c.UcctEmail, c.StaffId })
            .FirstOrDefaultAsync();

        if (contactInfo != null)
        {
            opId = contactInfo.StaffId;
            if (request.ImportAsCompleted)
            {
                podName = $"{contactInfo.UcctFirstname} {contactInfo.UcctSurname} ({contactInfo.UcctEmail})";
            }
        }
        else if (request.ImportAsCompleted)
        {
            podName = $"ContactID: {contactId}";
        }

        var autoJobs = request.Jobs.Where(j => j.JobNumber?.Trim().ToUpper() == "AUTOGENERATE").ToList();
        if (autoJobs.Count != 0)
        {
            int currentJobNumber = await Context.AssignJobNumbersAsync(client.Id, autoJobs.Count());
            string prefix = string.IsNullOrWhiteSpace(client.JobPrefix) ? client.Id.ToString() : client.JobPrefix.Trim();

            foreach (var j in autoJobs)
            {
                j.JobNumber = $"{prefix}{currentJobNumber.ToString().PadLeft(4, '0')}";
                currentJobNumber += 1;
            }
        }

        int clientId = client.Id;
        var firstJob = request.Jobs.FirstOrDefault();
        // An empty request.Jobs list slipped past validation would NRE on the
        // first-job dereference below. Fail cleanly with a message instead so
        // the operator sees "Nothing to import" rather than a 500.
        if (firstJob == null)
        {
            return refusedByReference.Count > 0
                ? ReportOnDemandOutcome(response, 0, refusedByReference)
                : BulkImportResponseUtility.AddMessageAndReturnResponse(response, "No jobs to import.");
        }

        var postalCode = IsNzTenant() ? firstJob.ToPostCode : firstJob.ToZipCode;
        var fromLocation = await GetLocationForZip(postalCode, clientId);

        List<int> createdJobIds = [];
        List<BulkImportJobCreateDto> failedJobs = [.. refusedByReference];
        var successfulJobCount = 0;
        var bookedWarnings = new List<string>(); // UC #1194: booked rows whose follow-up step failed

        // NZ truck rows take the direct-insert path; everything else stays in
        // the loop below. US and files with no truck speed keep every row here.
        var p2pJobs = request.Jobs;
        var truckWarnings = new List<string>();
        var itemJobs = new List<P2PItemJob>();
        if (IsNzTenant())
        {
            var split = await SplitTruckRows(request);
            p2pJobs = split.P2PRows;
            failedJobs.AddRange(split.Rejected);
            truckWarnings.AddRange(split.Warnings);
            if (split.TruckRows.Count > 0)
            {
                DateTime truckBookTime = TruckBookTime(request, client);
                var truck = await RunWizardTruckRows(contactId, request, split.TruckRows, truckBookTime, opId, podName);
                successfulJobCount += truck.Created;
                truckWarnings.AddRange(truck.Warnings);
                failedJobs.AddRange(split.TruckRows.Where(j => !string.IsNullOrEmpty(j.ErrorMessage)));
            }
        }

        foreach (var job in p2pJobs)
        {
            try
            {
                if (string.IsNullOrWhiteSpace(job.FromLatitude) || string.IsNullOrWhiteSpace(job.FromLongitude))
                {
                    await GeocodeJobFromAddress(job, request.MessageId, contactId);
                }

                ZoneLocationDto toZoneZip = null;
                if (IsUsTenant())
                {
                    toZoneZip = await Context.ZoneZips
                        .Where(z => z.Zip.ToString() == job.ToZipCode &&
                                   (z.ClientId == clientId || z.ClientId == null) &&
                                   z.ZoneName.LocationId.HasValue)
                        .OrderByDescending(z => z.ClientId)
                        .Select(z => new ZoneLocationDto
                        {
                            ZoneZipId = z.ZoneZipId,
                            LocationId = z.ZoneName.LocationId
                        })
                        .FirstOrDefaultAsync();
                }
                else
                {
                    if (int.TryParse(job.ToPostCode, out var toPostCode))
                    {
                        toZoneZip = await Context.BulkZonePostcodes
                            .Include(bzp => bzp.Depot)
                            .Where(bzp => bzp.PostCode == toPostCode &&
                                         bzp.DepotId.HasValue &&
                                         bzp.Depot != null &&
                                         bzp.Depot.Active == true)
                            .Select(bzp => new ZoneLocationDto
                            {
                                ZoneZipId = bzp.Id,
                                LocationId = bzp.DepotId
                            })
                            .FirstOrDefaultAsync();
                    }
                }

                var hasZoneRate = false;
                var rowWeight = P2PItemCalculator.RowWeight(job.Weight, job.TotalWeight, job.Quantity);
                // UC-1171: US uses the vehicle SplitOutVehicleRefusals picked (null when the tenant has none).
                int? vehicleSizeId = IsAuTenant() ? job.VehicleSizeId ?? 2
                    : IsUsTenant() ? job.VehicleSizeId
                    : job.Length > 120 || job.Width > 90 || job.Height > 90 || rowWeight.PerPallet > 400 ? 3 : 2;
                if (IsUsTenant() && fromLocation != null && toZoneZip != null)
                {
                    hasZoneRate = await Context.ZoneCombos
                        .Where(z =>
                            z.FromZoneNameId == fromLocation.ZoneZipId &&
                            z.ToZoneNameId == toZoneZip.ZoneZipId &&
                            z.VehicleSizeId == vehicleSizeId &&
                            z.Active.HasValue && z.Active == true)
                        .AnyAsync();
                }

                double? totalDistance = null;
                if (!hasZoneRate)
                {
                    totalDistance = await CalculateTotalDistance(job.FromLatitude, job.FromLongitude, job.ToLatitude, job.ToLongitude);
                }

                var jobIdParam = new OutputParameter<int?>();
                var messageParam = new OutputParameter<string>();

                DateTime bookTimeForRating = request.ScheduleId.HasValue && client.Schedule != null
                    ? DateTime.SpecifyKind(request.BookDate.Date.AddTicks(client.Schedule.StartTime.Ticks), request.BookDate.Kind)
                    : job.ResolvedBookDateTime ?? request.BookDate; // the row's own date and time first (#881)

                var bookTimeOnly = new DateTime(1900, 1, 1,
                    bookTimeForRating.Hour,
                    bookTimeForRating.Minute,
                    bookTimeForRating.Second,
                    bookTimeForRating.Kind);

                var fromAddress = string.IsNullOrEmpty(job.FromCompany)
                    ? job.FromAddress
                    : $"{job.FromCompany}, {job.FromAddress}";

                var toAddress = string.IsNullOrEmpty(job.ToCompany)
                    ? job.ToAddress
                    : $"{job.ToCompany}, {job.ToAddress}";

                int? courierId = null;
                if (!string.IsNullOrWhiteSpace(job.CourierCode))
                {
                    courierId = await Context.TucCouriers
                        .Where(c => c.Code == job.CourierCode && c.Active)
                        .AllowedForClient(Context, ownClientDriverAgentId)
                        .Select(c => c.UccrId)
                        .FirstOrDefaultAsync();
                }

                var pickupTimeZone = GetTimeZoneCode(job.FromLatitude, job.FromLongitude);
                var deliverByTimeZone = GetTimeZoneCode(job.ToLatitude, job.ToLongitude);

                if (IsNzTenant())
                {
                    var isWellingtonDepot = fromLocation != null &&
                                            !string.IsNullOrEmpty(fromLocation.AddressLine5) &&
                                            fromLocation.AddressLine5.ToLower().Contains("wellington");

                    await Context.Procedures.INT_stpJob_BulkInsertAsync(
                        jobNumber: job.JobNumber,
                        bookDate: bookTimeForRating.Date,
                        bookTime: bookTimeOnly,
                        clientID: request.ClientId,
                        clientCode: client.Code,
                        contact: job.FromContact ?? string.Empty,
                        amount: job.Amount ?? 0,
                        speed: job.SpeedId ?? request.SpeedId,
                        fromAddress: job.FromAddress ?? string.Empty,
                        fromSuburb: job.FromSuburb ?? string.Empty,
                        toAddress: toAddress,
                        toSuburb: job.ToSuburb ?? string.Empty,
                        toContact: job.ToContact ?? string.Empty,
                        toContactPhone: job.ToContactPhone ?? string.Empty,
                        size: (short?)vehicleSizeId,
                        qty: (short?)(job.Quantity ?? 1),
                        weight: (double?)rowWeight.Total,
                        courierID: courierId,
                        clientRefa: job.ClientRefA ?? string.Empty,
                        clientRefb: job.ClientRefB ?? string.Empty,
                        ourRef: job.OurRef ?? string.Empty,
                        deliverToPrivateBusiness: false,
                        deliverToLeaveID: null,
                        notes: job.Notes ?? string.Empty,
                        remoteJob: false,
                        trackingEmail: request.ImportAsCompleted ? null : (job.TrackingEmail ?? string.Empty),
                        trackingMobile: request.ImportAsCompleted ? null : (job.TrackingMobile ?? string.Empty),
                        proofOfDeliveryMobile: request.ImportAsCompleted ? null : (job.ToContactPhone ?? string.Empty),
                        proofOfDeliveryEmail: request.ImportAsCompleted ? null : (job.TrackingEmail ?? string.Empty),
                        // Lat/Lng SP params are nvarchar but INSERT into tucJob's
                        // decimal columns; SQL implicitly casts and blows up on
                        // empty string with SQL 8114 "Error converting data type
                        // nvarchar to numeric". Coerce whitespace/empty to null
                        // so the DespatchContextProcedures wrapper sends DBNull
                        // and the destination decimal column stays NULL.
                        pickUpLatitude: string.IsNullOrWhiteSpace(job.FromLatitude) ? null : job.FromLatitude,
                        pickUpLongitude: string.IsNullOrWhiteSpace(job.FromLongitude) ? null : job.FromLongitude,
                        deliveryLatitude: string.IsNullOrWhiteSpace(job.ToLatitude) ? null : job.ToLatitude,
                        deliveryLongitude: string.IsNullOrWhiteSpace(job.ToLongitude) ? null : job.ToLongitude,
                        prebookJob: false,
                        onHold: job.OnHold ?? false,
                        wellingtonJob: isWellingtonDepot,
                        nWDocJob: job.NationwideDoc ?? false,
                        runName: null,
                        fromGeoType: job.FromGeoType,
                        toGeoType: job.ToGeoType,
                        pODName: podName,
                        status: request.ImportAsCompleted ? 6 : 0,
                        complTime: request.ImportAsCompleted ? (DateTime?)TimeZoneUtility.GetTenantNow(_httpContextAccessor) : null, // #881 F3
                        jobDone: request.ImportAsCompleted,
                        sourceID: 3,
                        fromCompany: job.FromCompany ?? string.Empty,
                        fromExtra: string.Empty,
                        fromStreet: job.FromAddress ?? string.Empty,
                        fromPostCode: ParseNullableIntSafe(job.FromPostCode),
                        toCompany: job.ToCompany ?? string.Empty,
                        toExtra: string.Empty,
                        toStreet: job.ToAddress ?? string.Empty,
                        toPostCode: ParseNullableIntSafe(job.ToPostCode),
                        pickupTimeZone: pickupTimeZone,
                        deliverByTimeZone: deliverByTimeZone,
                        opID: opId
                    );

                    successfulJobCount++;
                    Log.Information("Successfully created NZ on-demand job: {JobJobNumber}", job.JobNumber);

                    // UC #1194: the SP has committed the job. Anything failing from
                    // here on is a warning on an imported row, not a failed row.
                    var tucJobId = 0;
                    AddIfWarning(bookedWarnings, await RunAfterBookingAsync(job.JobNumber, "its delivery note and items were not saved", async () =>
                        tucJobId = await Context.TucJobs
                            .Where(j => j.UcjbNumber == job.JobNumber)
                            .OrderByDescending(j => j.UcjbId)
                            .Select(j => j.UcjbId)
                            .FirstOrDefaultAsync()));

                    if (!string.IsNullOrWhiteSpace(job.Notes) && tucJobId > 0)
                    {
                        AddIfWarning(bookedWarnings, await RunAfterBookingAsync(job.JobNumber, "the delivery note was not saved",
                            () => InsertJobDeliveryNote(tucJobId, job.Notes, contactId)));
                    }

                    if (tucJobId > 0)
                    {
                        itemJobs.Add(ToItemJob(tucJobId, job));
                    }
                }
                else
                {
                    var auPrice = NoFixedPrice;
                    if (IsAuTenant())
                    {
                        auPrice = await ResolveAuFixedPriceAsync(new AuFixedPriceRow(
                            request.ClientId, request.SpeedId, vehicleSizeId!.Value, job.Amount, job.Base, job.Fuel, job.DriverPay,
                            job.FromLatitude, job.FromLongitude, job.FromState, ParseNullableIntSafe(job.FromZipCode),
                            job.ToLatitude, job.ToLongitude, job.ToState, ParseNullableIntSafe(job.ToZipCode),
                            job.Quantity ?? 1, rowWeight.PerPallet, job.Length, job.Width, job.Height, bookTimeForRating));
                        if (auPrice.Error != null)
                        {
                            job.ErrorMessage = auPrice.Error;
                            job.TruckRejected = true;
                            failedJobs.Add(job);
                            continue;
                        }
                    }

                    // US: DD_stpJob_InsertExcelerator (91 params - 3 new tail params
                    // passed here per the SP drift note at the top of the file).
                    await Context.Procedures.DD_stpJob_InsertExceleratorAsync(
                        bookedBy: job.FromContact ?? string.Empty,
                        fromAddress: fromAddress,
                        fromStreet: job.FromAddress ?? string.Empty,
                        fromBuilding: job.FromUnit ?? string.Empty,
                        fromCompany: job.FromCompany ?? string.Empty,
                        fromCity: job.FromCity ?? string.Empty,
                        fromState: job.FromState ?? string.Empty,
                        fromZipCode: ParseNullableIntSafe(job.FromZipCode),
                        speed: client.Speed.SystemName ?? string.Empty,
                        speedID: request.SpeedId,
                        toAddress: toAddress,
                        toStreet: job.ToAddress ?? string.Empty,
                        toBuilding: job.ToUnit ?? string.Empty,
                        toCompany: job.ToCompany ?? string.Empty,
                        toCity: job.ToCity ?? string.Empty,
                        toState: job.ToState ?? string.Empty,
                        toZipCode: ParseNullableIntSafe(job.ToZipCode),
                        toAddressType: null,
                        referenceA: job.ClientRefA ?? string.Empty,
                        referenceB: job.ClientRefB ?? string.Empty,
                        vehicleSizeID: vehicleSizeId,
                        // Numeric SP params typed as nvarchar. The SP internally CASTs to
                        // decimal/money, and CAST from string uses '.' as the decimal
                        // separator regardless of the server locale. Force InvariantCulture
                        // so a machine running under en-* other than en-US does not emit
                        // '5,5' and blow up with SQL 8114 "Error converting data type
                        // nvarchar to numeric".
                        totalWeight: rowWeight.Total.ToString(CultureInfo.InvariantCulture),
                        totalDistance: totalDistance?.ToString(CultureInfo.InvariantCulture) ?? "0",
                        @return: "0",
                        courierNotes: string.Empty,
                        clientNotes: job.Notes ?? string.Empty,
                        // UC #1194: NULL, not ''. The SP only tests IS NOT NULL, so ''
                        // wrote an empty Pickup Notes and Delivery Notes row per job.
                        pickupNotes: null,
                        deliveryNotes: null,
                        fromContactName: job.FromContact ?? string.Empty,
                        fromPhoneNumber: string.Empty,
                        toContactName: job.ToContact ?? string.Empty,
                        toPhoneNumber: job.ToContactPhone ?? string.Empty,
                        type: "1",
                        pickUpFrom: "1",
                        quantity: (job.Quantity ?? 1).ToString(CultureInfo.InvariantCulture),
                        leaveNotHome: "Signature Required",
                        jobNotificationType: null,
                        jobNotificationEmail: job.TrackingEmail ?? string.Empty,
                        jobNotificationMobile: job.TrackingMobile ?? string.Empty,
                        toAddressCode: string.Empty,
                        fromAddressCode: string.Empty,
                        clientID: request.ClientId,
                        time: bookTimeForRating,
                        hold: false,
                        fixedAmount: auPrice.Price?.Total ?? job?.Amount,
                        agentAmount: null,
                        agentCourierID: courierId,
                        fuelSurchargeAmount: null,
                        ourRef: job.OurRef ?? string.Empty,
                        pickUpLatitude: string.IsNullOrWhiteSpace(job.FromLatitude) ? null : job.FromLatitude,
                        pickUpLongitude: string.IsNullOrWhiteSpace(job.FromLongitude) ? null : job.FromLongitude,
                        deliveryLatitude: string.IsNullOrWhiteSpace(job.ToLatitude) ? null : job.ToLatitude,
                        deliveryLongitude: string.IsNullOrWhiteSpace(job.ToLongitude) ? null : job.ToLongitude,
                        pickup: null,
                        dropoff: null,
                        privateRes: null,
                        truckStartTime: null,
                        truckHours: null,
                        jobNumber: job.JobNumber,
                        storageState: null,
                        deliveryState: null,
                        sourceId: 3,
                        totalPallets: 0,
                        extraStopOffs: 0,
                        dryIceWeight: 0,
                        cubic: P2PItemCalculator.JobCubic(job.Length, job.Width, job.Height, job.Quantity, job.PackageName, isNz: false),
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
                        tenantCurrentTime: bookTimeForRating,
                        dimensionsType: 0,
                        cubicList: string.Empty,
                        weightList: string.Empty,
                        barcodeList: string.Empty,
                        forceTucJobPush: false,
                        jobBookingID: 0,
                        pickupReadyDateTime: bookTimeForRating,
                        jobID: jobIdParam,
                        message: messageParam
                    );

                    if (jobIdParam.Value is > 0)
                    {
                        if (auPrice.Breakdown != null)
                        {
                            var breakdownWarning = await ApplyAuFixedPriceBreakdownAsync(jobIdParam.Value.Value, job.JobNumber ?? string.Empty, auPrice.Breakdown);
                            if (breakdownWarning != null)
                            {
                                truckWarnings.Add(breakdownWarning);
                            }
                        }

                        createdJobIds.Add(jobIdParam.Value.Value);
                        successfulJobCount++;

                        job.JobNumber = job.JobNumber;

                        // UC #1194: the SP has committed the job. A failure in the
                        // steps below is a warning on an imported row, not a failed row.
                        if (request.ImportAsCompleted)
                        {
                            AddIfWarning(bookedWarnings, await RunAfterBookingAsync(job.JobNumber, "it was not marked completed", async () =>
                            {
                                var tucJob = await Context.TucJobs.FindAsync(jobIdParam.Value.Value);
                                if (tucJob != null)
                                {
                                    var contact = await Context.TucClientContacts
                                        .Where(c => c.UcctId == contactId)
                                        .Select(c => new { c.UcctFirstname, c.UcctSurname, c.UcctEmail })
                                        .FirstOrDefaultAsync();

                                    var userName = contact != null
                                        ? $"{contact.UcctFirstname} {contact.UcctSurname} ({contact.UcctEmail})"
                                        : $"ContactID: {contactId}";

                                    var completedAt = TimeZoneUtility.GetTenantNow(_httpContextAccessor); // #881 F3
                                    var completionNote = $"\n[BulkImport] Job imported as completed by {userName} on {BulkImportNoteTime.Format(completedAt)}.";

                                    tucJob.UcjbStatus = 6;
                                    tucJob.UcjbComplTime = completedAt;
                                    tucJob.UcjbPodname = userName;
                                    tucJob.UcjbNotes = string.IsNullOrEmpty(tucJob.UcjbNotes)
                                        ? completionNote
                                        : tucJob.UcjbNotes + completionNote;
                                    tucJob.UcjbJobDone = true;
                                    tucJob.TrackingMethod = null;
                                    tucJob.TrackingEmail = null;
                                    tucJob.TrackingMobile = null;
                                    tucJob.ProofOfDelivery = null;
                                    tucJob.ProofOfDeliveryEmail = null;
                                    tucJob.ProofOfDeliveryMobile = null;

                                    await Context.SaveChangesAsync();
                                    Log.Information("Marked US job {JobJobNumber} (ID: {Value}) as completed during import", job.JobNumber, jobIdParam.Value);
                                }
                            }));
                        }

                        AddIfWarning(bookedWarnings, await RunAfterBookingAsync(job.JobNumber, "the delivery note was not saved",
                            () => InsertJobDeliveryNote(jobIdParam.Value.Value, job.Notes, contactId)));

                        itemJobs.Add(ToItemJob(jobIdParam.Value.Value, job));

                        Log.Information("Successfully created US job: {JobJobNumber}, JobID: {Value}", job.JobNumber, jobIdParam.Value);
                    }
                    else
                    {
                        var spError = string.IsNullOrWhiteSpace(messageParam.Value?.ToString())
                            ? "Stored procedure returned a failure status with no error message."
                            : messageParam.Value.ToString();
                        Log.Error("({RequestMessageId}) Failed to create US on-demand job '{JobJobNumber}' (Client {RequestClientId}). SP message: {SpError}", request.MessageId, job.JobNumber, request.ClientId, spError);
                        job.ErrorMessage = spError;
                        failedJobs.Add(job);
                    }
                }
            }
            catch (Exception ex)
            {
                var friendlyError = BuildFriendlyJobError(ex);
                Log.Error(ex, "({RequestMessageId}) Error creating on-demand job '{JobJobNumber}' (Client {RequestClientId}, Speed {RequestSpeedId}). Reason: {FriendlyError}", request.MessageId, job.JobNumber, request.ClientId, request.SpeedId, friendlyError);
                job.ErrorMessage = friendlyError;
                failedJobs.Add(job);
            }
        }

        foreach (var warning in truckWarnings)
            response.Messages.Add(new MessageDto { Message = warning });
        foreach (var warning in await InsertP2PItems(itemJobs))
            response.Messages.Add(new MessageDto { Message = warning });
        response.Warnings.AddRange(bookedWarnings);

        return ReportOnDemandOutcome(response, successfulJobCount, failedJobs);
    }

    private static BulkImportResponse ReportOnDemandOutcome(BulkImportResponse response, int successfulJobCount, List<BulkImportJobCreateDto> failedJobs)
    {
        if (successfulJobCount > 0)
        {
            response.Success = true;

            if (failedJobs.Count != 0)
            {
                response.Jobs = [.. failedJobs];
                response.Messages.Add(new MessageDto
                {
                    Message = $"Warning: {successfulJobCount} job(s) were created. {failedJobs.Count} job(s) failed. See the table below for the reason against each failed job."
                });
                foreach (var f in failedJobs)
                {
                    response.Messages.Add(new MessageDto
                    {
                        Message = $"Job {f.JobNumber}: {(string.IsNullOrWhiteSpace(f.ErrorMessage) ? "Unknown error - check server logs." : f.ErrorMessage)}"
                    });
                }
            }
            else
            {
                response.Messages.Add(new MessageDto
                {
                    Message = $"Success: {successfulJobCount} job(s) were created successfully."
                });
            }
        }
        else
        {
            response.Success = false;
            response.Messages.Add(new MessageDto { Message = $"Failed to create any of the {failedJobs.Count} job(s). See per-job reasons below." });
            foreach (var f in failedJobs)
            {
                response.Messages.Add(new MessageDto
                {
                    Message = $"Job {f.JobNumber}: {(string.IsNullOrWhiteSpace(f.ErrorMessage) ? "Unknown error - check server logs." : f.ErrorMessage)}"
                });
            }
            response.Jobs = [.. failedJobs];
        }

        return response;
    }

    private static P2PItemJob ToItemJob(int jobId, BulkImportJobCreateDto job) => new(
        jobId, job.JobNumber!.Trim(), job.Quantity ?? 1, job.Length, job.Width, job.Height,
        P2PItemCalculator.RowWeight(job.Weight, job.TotalWeight, job.Quantity).PerPallet, job.PackageName);

    // The jobs exist by now, so a failure here leaves a job without items rather
    // than no job. It is reported, not counted as a failed row: importing the row
    // again would book the job twice.
    private async Task<List<string>> InsertP2PItems(IReadOnlyList<P2PItemJob> jobs)
    {
        var failures = await _p2pItemInserter.InsertAsync(jobs, IsNzTenant());
        return
        [
            .. failures
                .Select(f => $"Job {f.JobNumber} was created, but its item lines could not be saved: {f.Error}")
        ];
    }

    // ---- ProcessRoutedJobs ------------------------------------------------

    // #316/#319 server side. Blank required cells used to reach a bare
    // .Trim() in the job build and surface as "Import failed: <stack>". Row N
    // is 1-based within THIS request; the wizard sends one request per depot,
    // so on a multi-depot import N counts that depot's rows, not the
    // spreadsheet row. Labels match the Map Columns step for the tenant.
    private List<string> ValidateRows(IEnumerable<BulkImportJobCreateDto>? rows)
    {
        var contactLabel = IsNzTenant() ? "To Contact" : "Contact";
        var addressLabel = IsNzTenant() ? "To Address" : "Address";
        var jobs = rows?.ToList() ?? [];
        var errors = new List<string>();
        for (var i = 0; i < jobs.Count; i++)
        {
            var j = jobs[i];
            if (string.IsNullOrWhiteSpace(j.ToContact))
            {
                errors.Add($"Row {i + 1}: {contactLabel} is blank");
            }

            if (string.IsNullOrWhiteSpace(j.ToAddress))
            {
                errors.Add($"Row {i + 1}: {addressLabel} is blank");
            }

            if (string.IsNullOrWhiteSpace(j.JobNumber))
            {
                errors.Add($"Row {i + 1}: Job Number is blank");
            }
        }
        return errors;
    }

    private async Task<BulkImportResponse> ProcessRoutedJobs(int contactId, BulkImportRequest request, BulkImportResponse response, dynamic client)
    {
        var rowErrors = ValidateRows(request.Jobs);
        if (rowErrors.Count > 0)
        {
            foreach (var e in rowErrors) BulkImportResponseUtility.AddMessageAndReturnResponse(response, e);
            return response;
        }

        if (client == null)
        {
            return BulkImportResponseUtility.AddMessageAndReturnResponse(response, "Invalid client.");
        }

        // Every row is saved to tblBulkJob with the client's code. Refuse a code
        // the column cannot hold before anything is saved, instead of a SQL 2628.
        string? longCodeRefusal = ClientCodeTooLongRefusal((string?)client.Code);
        if (longCodeRefusal != null)
        {
            return BulkImportResponseUtility.AddMessageAndReturnResponse(response, longCodeRefusal);
        }

        // MVP: coerce wizard-omitted SpeedId to the client's default BEFORE we
        // scan for a matching schedule so the schedule lookup uses the real
        // speed. Was previously done further down the method.
        if (request.SpeedId == 0 && client.Speed?.UcjtId is int defaultSpeedIdEarly)
        {
            request.SpeedId = defaultSpeedIdEarly;
        }

        // Runs BEFORE the schedule's OriginType is read below, so an
        // auto-picked client- or direct-origin schedule gets its origin
        // handling too (it used to run after, so an auto-picked schedule was
        // always treated as depot origin).
        // NZ wizard hard-codes scheduleId=null. When a schedule row matches
        // day+speed+client the legacy code threw "Schedule is required." here;
        // instead auto-resolve the schedule ID up front so the request behaves
        // as if the wizard had picked it. Same coercion pattern as SpeedId.
        if (!request.ScheduleId.HasValue)
        {
            var lookupDayOfWeek = request.BookDate.DayOfWeek == DayOfWeek.Sunday ? (short)7 : (short)request.BookDate.DayOfWeek;
            // Only schedules this client can book (BookableSchedules, the
            // same rule as the wizard picker). Before 2026-12-01 this took
            // any day row with ClientId NULL, i.e. any schedule built in
            // Schedules NEW, including another client's.
            var resolvedScheduleId = (await BookableSchedules.LoadAsync(Context, request.ClientId))
                .Where(s => s.DayOfWeek == lookupDayOfWeek
                    && (!s.SpeedId.HasValue || s.SpeedId == request.SpeedId))
                // Prefer the client's own schedule over a default so per-client
                // schedules take precedence when both exist.
                .OrderByDescending(s => s.IsClientOwn)
                .ThenByDescending(s => s.SpeedId.HasValue)
                .ThenBy(s => s.BulkRunScheduleId)
                .Select(s => (int?)s.BulkRunScheduleId)
                .FirstOrDefault();
            if (resolvedScheduleId.HasValue)
            {
                request.ScheduleId = resolvedScheduleId;
                var scheduleIdForLookup = resolvedScheduleId.Value;
                // client.Schedule was loaded gated on request.ScheduleId.HasValue
                // so it is currently null. Load it now against the resolved ID
                // (already checked bookable above).
                var scheduleSlice = await Context.TblBulkRunSchedules
                    .Where(s => s.BulkRunScheduleId == scheduleIdForLookup)
                    .Select(s => new
                    {
                        s.BulkRunScheduleId,
                        s.StartTime,
                        s.CutoffHours,
                        s.ClientId,
                        s.SpeedId,
                        s.RegionNavigation.FromCompany,
                        s.RegionNavigation.FromAddress,
                        s.RegionNavigation.FromSuburb,
                        s.RegionNavigation.FromPostCode,
                        s.RegionNavigation.PickupLatitude,
                        s.RegionNavigation.PickupLongitude
                    })
                    .FirstOrDefaultAsync();

                if (scheduleSlice != null)
                {
                    // Rebuild `client` (dynamic) with the same shape but with
                    // Schedule populated so the rest of the method reads it as
                    // if the wizard had shipped a matching ScheduleId.
                    client = new
                    {
                        client.Id,
                        client.Code,
                        client.Name,
                        client.JobPrefix,
                        client.UcclAddress,
                        client.UcclSuburbId,
                        client.UcclSuburbName,
                        client.UcclPostCode,
                        client.Latitude,
                        client.Longitude,
                        client.Speed,
                        Schedule = scheduleSlice,
                        client.CreatBulkHomeDeliveryPickupJob,
                        client.ContentsUnknownForBulkJobs
                    };
                }
            }
        }

        var schedule = await Context.TblBulkRunSchedules.Include(s => s.RegionNavigation)
            .FirstOrDefaultAsync(s => s.BulkRunScheduleId == request.ScheduleId);

        // Client origin (schedule-origin spec 4.4). A schedule that starts at
        // the client's address must stamp the client site's coordinates, never
        // the dispatch depot's, so the import behaves as if the operator had
        // ticked "Route starts from client site" and the schedule-depot step
        // below is skipped. On BOTH tenants: the existing client-site branch
        // was gated on isUs, which would have left NZ imports resolving at the
        // depot step and producing silently wrong run starts.
        //
        // Reads the stored OriginType, never the spec's 5.2 derivation. This
        // is a write path.
        var clientOrigin = schedule != null && await Context.BulkRunScheduleHeaders
            .AsNoTracking()
            .AnyAsync(h => h.ScheduleId == schedule.ScheduleId && h.OriginType == "client");
        // Direct origin (2026-10-08). The row's OWN From address is the
        // pickup, so unlike client origin this does NOT imply
        // RouteFromClientSite: the client's saved site address has nothing to
        // do with where a Direct job starts, and setting the flag would let
        // the preprocessing block below backfill the client's address over an
        // unmapped row instead of refusing it. The schedule-depot step is
        // skipped for the same reason client origin skips it - stamping the
        // dispatch depot would put the run start in the wrong place.
        var directOrigin = schedule != null && await Context.BulkRunScheduleHeaders
            .AsNoTracking()
            .AnyAsync(h => h.ScheduleId == schedule.ScheduleId && h.OriginType == "direct");
        if (clientOrigin)
        {
            request.RouteFromClientSite = true;

            // Spec 4.5: refuse rather than fall back to a depot. A silently
            // wrong run start is the exact failure this feature exists to
            // remove, so a client-origin import with nothing to start from is
            // an error, not something to paper over with the dispatch depot's
            // coordinates.
            var clientHasSite = client.Latitude != null && client.Longitude != null;
            var anyRowHasCoords = request.Jobs.Any(j =>
                !string.IsNullOrWhiteSpace(j.FromLatitude) &&
                !string.IsNullOrWhiteSpace(j.FromLongitude));
            if (!clientHasSite && !anyRowHasCoords)
            {
                return BulkImportResponseUtility.AddMessageAndReturnResponse(
                    response,
                    $"{client.Name} has no geocoded site address and the rows carry no "
                    + "pickup coordinates. This schedule starts at the client's address, so "
                    + "the runs would start in the wrong place. Geocode the client's site "
                    + "address first.");
            }
        }

        TblBulkRegion originRegion = null;
        if (request.OriginLocationId.HasValue)
        {
            originRegion = await Context.TblBulkRegions
                .Where(r => r.BulkRegionId == request.OriginLocationId.Value && r.Active == true)
                .FirstOrDefaultAsync();
            if (originRegion == null)
            {
                return BulkImportResponseUtility.AddMessageAndReturnResponse(response, "Selected Origin Location does not exist or is not active.");
            }
        }

        if (request.ScheduleId.HasValue)
        {
            if (client.Schedule == null)
            {
                return BulkImportResponseUtility.AddMessageAndReturnResponse(response, "Invalid schedule.");
            }

            var tenantNow = TimeZoneUtility.GetTenantNow(_httpContextAccessor);
            var scheduleStartTime = DateTime.SpecifyKind(
                request.BookDate.Date.AddTicks(client.Schedule.StartTime.Ticks),
                request.BookDate.Kind);
            var cutoffTime = scheduleStartTime.AddHours(client.Schedule.CutoffHours >= 0 ? client.Schedule.CutoffHours * -1 : client.Schedule.CutoffHours);

            Log.Information($"({request.MessageId})({contactId}) [Schedule Cutoff] Checking schedule cutoff. " +
                $"ScheduleId: {request.ScheduleId}, " +
                $"BookDate: {request.BookDate:yyyy-MM-dd}, StartTime: {client.Schedule.StartTime}, " +
                $"CutoffHours: {client.Schedule.CutoffHours}, TenantNow: {tenantNow:yyyy-MM-dd HH:mm:ss}, " +
                $"ScheduleStartTime: {scheduleStartTime:yyyy-MM-dd HH:mm:ss}, CutoffTime: {cutoffTime:yyyy-MM-dd HH:mm:ss}");

            if (tenantNow >= cutoffTime)
            {
                Log.Warning($"({request.MessageId})({contactId}) [Schedule Cutoff] CUTOFF EXCEEDED! " +
                    $"TenantNow: {tenantNow:yyyy-MM-dd HH:mm:ss} >= CutoffTime: {cutoffTime:yyyy-MM-dd HH:mm:ss}");
                return BulkImportResponseUtility.AddMessageAndReturnResponse(response, "Schedule cutoff exceeded.");
            }
        }
        // Note: SpeedId coercion + schedule auto-resolve now run before the
        // ScheduleId.HasValue branch above, so this else / duplicate coercion
        // no longer needs to fire. Kept the "Invalid speed." validator here.
        if (client.Speed?.UcjtId != request.SpeedId || (request.ScheduleId.HasValue && client.Schedule.SpeedId > 0 && client.Schedule.SpeedId != request.SpeedId))
        {
            return BulkImportResponseUtility.AddMessageAndReturnResponse(response, "Invalid speed.");
        }

        // Client-origin schedule preprocessing. A schedule whose OriginType is
        // 'client' starts at the client's saved site, so rows with an empty
        // FromAddress are backfilled from it here and then resolve through
        // the RouteFromClientSite branch below (clientOrigin sets that flag).
        //
        // The operator's "Route starts from client site" checkbox does NOT
        // trigger this backfill: per Steve's brief item 5 and legacy
        // BulkImportHyper, the checkbox means "use the uploaded From columns",
        // and the validator already refuses a ticked US batch with a blank
        // From Address. Substituting the client's saved address would silently
        // replace what the operator uploaded.
        if (clientOrigin && !string.IsNullOrWhiteSpace((string)client.UcclAddress))
        {
            var clientAddress = ((string)client.UcclAddress).Trim();
            string clientLat = client.Latitude?.ToString();
            string clientLng = client.Longitude?.ToString();
            var clientSuburbName = client.UcclSuburbName as string;
            var clientPostCode = client.UcclPostCode as string;

            foreach (var j in request.Jobs)
            {
                if (string.IsNullOrWhiteSpace(j.FromAddress))
                {
                    j.FromAddress = clientAddress;
                    if (string.IsNullOrWhiteSpace(j.FromLatitude) && !string.IsNullOrWhiteSpace(clientLat))
                    {
                        j.FromLatitude = clientLat;
                    }

                    if (string.IsNullOrWhiteSpace(j.FromLongitude) && !string.IsNullOrWhiteSpace(clientLng))
                    {
                        j.FromLongitude = clientLng;
                    }

                    if (IsNzTenant())
                    {
                        if (string.IsNullOrWhiteSpace(j.FromSuburb) && !string.IsNullOrWhiteSpace(clientSuburbName))
                        {
                            j.FromSuburb = clientSuburbName;
                        }

                        if (string.IsNullOrWhiteSpace(j.FromPostCode) && !string.IsNullOrWhiteSpace(clientPostCode))
                        {
                            j.FromPostCode = clientPostCode;
                        }
                    }
                    else
                    {
                        // US: no UcclCity/State on TucClient, so leave those
                        // empty. The zip-precedence path uses UcclPostCode
                        // when present.
                        if (string.IsNullOrWhiteSpace(j.FromZipCode) && !string.IsNullOrWhiteSpace(clientPostCode))
                        {
                            j.FromZipCode = clientPostCode;
                        }
                    }
                }
            }
        }

        var suburbs = await Context.TucSuburbs
          .Select(s => new
          {
              s.UcsuId,
              s.UcsuName,
              s.PostCode
          })
          .ToListAsync();

        // #333: the exact tucSuburb name, then a suburb the client (or
        // tenant-wide) remembered in Fix Suburbs, then the shared normaliser
        // (only when unambiguous); the same order the wizard's Fix Suburbs
        // uses. Exact goes first because alias keys are normalised: a fix
        // for 'St. Albans' must not capture a sheet 'St Albans'. Staff
        // Import uses the same order.
        var suburbAliases = IsNzTenant()
            ? await BulkSuburbAliases.LoadAsync(Context, [request.ClientId])
            : [];
        var suburbNamesById = suburbs.GroupBy(s => s.UcsuId).ToDictionary(g => g.Key, g => g.First().UcsuName);
        var exactSuburb = BulkSuburbAliases.ExactSuburbMatcher(suburbs.Select(s => s.UcsuName));
        var matchSuburb = BulkSuburbAliases.SuburbMatcher(suburbs.Select(s => s.UcsuName));

        var resolvedOrigins = request.Jobs.ToDictionary(j => j, j => ResolveRoutedOriginLocal(j));
        var originResolutionErrors = resolvedOrigins.Where(kv => kv.Value.Error != null).ToList();
        if (originResolutionErrors.Count != 0)
        {
            var firstErr = originResolutionErrors.First().Value.Error;
            return BulkImportResponseUtility.AddMessageAndReturnResponse(response,
                $"Could not resolve a rating origin for {originResolutionErrors.Count} job(s). {firstErr}");
        }

        var courierCodeToIdMap = new Dictionary<string, int?>();
        if (request.ImportAsCompleted)
        {
            var courierCodes = request.Jobs
                .Where(j => !string.IsNullOrWhiteSpace(j.CourierCode))
                .Select(j => j.CourierCode.Trim().ToUpper())
                .Distinct()
                .ToList();

            if (courierCodes.Count != 0)
            {
                // M4d: a Client Driver can't take tenant work. Refuse the import naming the rows,
                // as ValidateRows does; the client's own Client Drivers are fine on a type-7 import.
                var refusedCodes = await Context.RefusedCourierCodesAsync(request.ClientId, courierCodes);
                if (refusedCodes.Count > 0)
                {
                    var rowNo = 0;
                    foreach (var j in request.Jobs)
                    {
                        rowNo++;
                        if (!string.IsNullOrWhiteSpace(j.CourierCode) && refusedCodes.Contains(j.CourierCode.Trim().ToUpperInvariant()))
                        {
                            BulkImportResponseUtility.AddMessageAndReturnResponse(response,
                                $"Row {rowNo}: {CourierCandidateFilter.RefusalMessage} (courier {j.CourierCode.Trim()})");
                        }
                    }
                    return response;
                }
                var ownAgentId = await Context.OwnClientDriverAgentIdAsync(request.ClientId);
                var couriers = await Context.TucCouriers
                    .Where(c => courierCodes.Contains(c.Code.ToUpper()) && c.Active)
                    .AllowedForClient(Context, ownAgentId)
                    .Select(c => new { c.Code, c.UccrId })
                    .ToListAsync();

                foreach (var courier in couriers)
                {
                    courierCodeToIdMap[courier.Code.ToUpper()] = courier.UccrId;
                }
            }
        }

        // AU names its vehicle per row; any row that doesn't resolve refuses the import, as above.
        var auVehicles = new Dictionary<BulkImportJobCreateDto, int>();
        if (IsAuTenant())
        {
            var sizes = await Context.VehicleSizes
                .Select(v => new BulkVehicle(v.VehicleSizeId, v.VehicleName))
                .ToListAsync();
            var rowNo = 0;
            foreach (var j in request.Jobs)
            {
                rowNo++;
                var vehicle = BulkVehicleResolver.Resolve(sizes, j.Vehicle);
                if (vehicle.IsMatch)
                {
                    auVehicles[j] = vehicle.VehicleSizeId!.Value;
                }
                else
                {
                    BulkImportResponseUtility.AddMessageAndReturnResponse(response, $"Row {rowNo}: {vehicle.Error}");
                }
            }

            if (auVehicles.Count != request.Jobs.Count())
            {
                return response;
            }
        }

        // UC-1171: US takes the vehicle from the file, else the booking page's default. A Vehicle cell
        // that names no vehicle of this client refuses the import, as AU does above.
        var usVehicles = new Dictionary<BulkImportJobCreateDto, int?>();
        if (IsUsTenant())
        {
            var (sizes, contactDefault) = await LoadUsVehicleChoiceAsync(request.ClientId, contactId);
            var rowNo = 0;
            var anyRefused = false;
            foreach (var j in request.Jobs)
            {
                rowNo++;
                var pick = BulkVehicleDefault.Pick(sizes, j.Vehicle, contactDefault);
                if (pick.IsRefused)
                {
                    BulkImportResponseUtility.AddMessageAndReturnResponse(response, $"Row {rowNo}: {pick.Error}");
                    anyRefused = true;
                }
                else
                {
                    usVehicles[j] = pick.VehicleSizeId;
                }
            }

            if (anyRefused)
            {
                return response;
            }
        }

        List<TblBulkJob> jobs =
        [
            .. request.Jobs
                .Select(j => new TblBulkJob()
                {
                    JobNumber = j.JobNumber?.Trim().ToUpper(),
                    BookDate = request.BookDate.Date,
                    BookTime = request.ScheduleId.HasValue
                        ? DateTime.SpecifyKind(request.BookDate.Date.AddTicks(client.Schedule.StartTime.Ticks),
                            request.BookDate.Kind)
                        : request.BookDate,
                    Speed = request.SpeedId,
                    ClientId = request.ClientId,
                    ClientCode = client.Code,
                    Contact = string.IsNullOrWhiteSpace(j.FromContact) ? null : j.FromContact.Trim(),
                    FromCompany = resolvedOrigins[j].FromCompany,
                    FromAddress = resolvedOrigins[j].FromAddress,
                    FromSuburb = resolvedOrigins[j].FromSuburb,
                    FromPostCode = resolvedOrigins[j].FromPostCode,
                    PickUpLatitude = resolvedOrigins[j].PickUpLatitude,
                    PickUpLongitude = resolvedOrigins[j].PickUpLongitude,
                    FromGeoType = resolvedOrigins[j].FromGeoType,
                    PickupAddressLine1 = resolvedOrigins[j].AddressLine1,
                    PickupAddressLine2 = resolvedOrigins[j].AddressLine2,
                    PickupAddressLine3 = resolvedOrigins[j].AddressLine3,
                    PickupAddressLine4 = resolvedOrigins[j].AddressLine4,
                    PickupAddressLine5 = resolvedOrigins[j].AddressLine5,
                    PickupAddressLine6 = resolvedOrigins[j].AddressLine6,
                    PickupAddressLine7 = resolvedOrigins[j].AddressLine7,
                    PickupAddressLine8 = resolvedOrigins[j].AddressLine8,
                    DeliverToContact = j.ToContact?.Trim(),
                    DeliverToPhone = string.IsNullOrWhiteSpace(j.ToContactPhone) ? null : j.ToContactPhone.Trim(),
                    ToCompany = string.IsNullOrWhiteSpace(j.ToCompany) ? null : j.ToCompany.Trim(),
                    ToAddress = string.IsNullOrWhiteSpace(j.ToCompany)
                        ? j.ToAddress?.Trim()
                        : j.ToCompany.Trim() + AddressService.TO_COMPANY_SEPERATOR + j.ToAddress?.Trim(),
                    ToSuburb = IsNzTenant() ? NzSuburb(j.ToSuburb, j.ToPostCode) : null,
                    ToPostCode = ParseNullableIntSafe(IsNzTenant() ? j.ToPostCode : j.ToZipCode) ?? 0,
                    DeliveryLatitude = string.IsNullOrWhiteSpace(j.ToLatitude) ? null : j.ToLatitude.Trim(),
                    DeliveryLongitude = string.IsNullOrWhiteSpace(j.ToLongitude) ? null : j.ToLongitude.Trim(),
                    ToGeoType = j.ToGeoType,
                    DeliveryAddressLine1 = string.IsNullOrWhiteSpace(j.ToCompany) ? null : j.ToCompany.Trim(),
                    DeliveryAddressLine2 = null,
                    DeliveryAddressLine3 = null,
                    DeliveryAddressLine4 = j.ToAddress?.Trim(),
                    DeliveryAddressLine5 = IsNzTenant()
                        ? NzSuburb(j.ToSuburb, j.ToPostCode)
                        : j.ToCity,
                    DeliveryAddressLine6 = IsNzTenant() ? null : j.ToState,
                    DeliveryAddressLine7 = IsNzTenant() ? j.ToPostCode?.Trim() : j.ToZipCode,
                    DeliveryAddressLine8 = null,
                    Qty = j.Quantity ?? 1,
                    Length = j.Length,
                    Width = j.Width,
                    Height = j.Height,
                    Weight = j.Weight,
                    Size = IsAuTenant() ? auVehicles[j]
                        : IsUsTenant() ? usVehicles[j]
                        : EstimateVehicleSize(j.Length, j.Width, j.Height, j.Weight),
                    ClientRefa = string.IsNullOrWhiteSpace(j.ClientRefA) ? null : j.ClientRefA.Trim(),
                    ClientRefb = string.IsNullOrWhiteSpace(j.ClientRefB) ? null : j.ClientRefB.Trim(),
                    OurRef = string.IsNullOrWhiteSpace(j.OurRef) ? null : j.OurRef.Trim(),
                    Notes = string.IsNullOrWhiteSpace(j.Notes) ? null : j.Notes.Trim(),
                    TrackingEmail = request.ImportAsCompleted
                        ? null
                        : (string.IsNullOrWhiteSpace(j.TrackingEmail) ? null : j.TrackingEmail.Trim()),
                    TrackingMobile = request.ImportAsCompleted
                        ? null
                        : (string.IsNullOrWhiteSpace(j.TrackingMobile) ? null : j.TrackingMobile.Trim()),
                    ProofOfDeliveryEmail = request.ImportAsCompleted
                        ? null
                        : (string.IsNullOrWhiteSpace(j.TrackingEmail) ? null : j.TrackingEmail.Trim()),
                    ProofOfDeliveryMobile = request.ImportAsCompleted
                        ? null
                        : (string.IsNullOrWhiteSpace(j.TrackingMobile) ? null : j.TrackingMobile.Trim()),
                    JobStatus = request.ImportAsCompleted ? 6 : 0,
                    Done = request.ImportAsCompleted,
                    RemoteJob = client.Speed.ZoneRated ?? false,
                    Amount = j.Amount,
                    ScheduleId = request.ScheduleId,
                    DropOffLocationId = schedule?.DropOffLocationId,
                    StorageState = schedule?.StorageState,
                    DeliveryState = schedule?.DeliveryState,
                    ScheduleName = schedule?.Name,
                    SourceId = 3,
                    LoggedInContactId = contactId,
                    CourierPercentageOverride = j.CourierPercentageOverride,
                    CourierId = request.ImportAsCompleted && !string.IsNullOrWhiteSpace(j.CourierCode)
                        ? (courierCodeToIdMap.ContainsKey(j.CourierCode.Trim().ToUpper())
                            ? courierCodeToIdMap[j.CourierCode.Trim().ToUpper()]
                            : null)
                        : null,
                    ContentsUnknownAtPickup = client.ContentsUnknownForBulkJobs
                })
        ];

        if (IsNzTenant() && jobs.Any(j => string.IsNullOrWhiteSpace(j.FromSuburb) || string.IsNullOrWhiteSpace(j.ToSuburb)))
        {
            return BulkImportResponseUtility.AddMessageAndReturnResponse(response, InvalidSuburbsMessage(request.Jobs, jobs));
        }

        var autoJobs = jobs.Where(j => j.JobNumber.Trim().ToUpper() == "AUTOGENERATE").ToList();
        if (autoJobs.Count != 0)
        {
            int currentJobNumber = await Context.AssignJobNumbersAsync(client.Id, autoJobs.Count());
            foreach (var j in autoJobs)
            {
                j.JobNumber = $"{(string.IsNullOrWhiteSpace(client.JobPrefix) ? client.Id.ToString() : client.JobPrefix.Trim())}{currentJobNumber.ToString().PadLeft(4, '0')}";
                currentJobNumber += 1;
            }
        }

        if (!request.isKmRatedJobs)
        {
            var ratedJobs = await PriceAndSplitJobsAndReturnKmRatedJobs(request.MessageId, jobs, request.ScheduleId);

            if (request.ScheduleId.HasValue)
            {
                var tenantNow = TimeZoneUtility.GetTenantNow(_httpContextAccessor);
                var scheduleStartTime = DateTime.SpecifyKind(
                    request.BookDate.Date.AddTicks(client.Schedule.StartTime.Ticks),
                    request.BookDate.Kind);
                var cutoffTime = scheduleStartTime.AddHours(client.Schedule.CutoffHours >= 0 ? client.Schedule.CutoffHours * -1 : client.Schedule.CutoffHours);

                Log.Information($"({request.MessageId})({contactId}) [Schedule Cutoff - Post-Pricing] Re-checking cutoff after pricing. " +
                    $"TenantNow: {tenantNow:yyyy-MM-dd HH:mm:ss}, CutoffTime: {cutoffTime:yyyy-MM-dd HH:mm:ss}");

                if (tenantNow >= cutoffTime)
                {
                    Log.Warning($"({request.MessageId})({contactId}) [Schedule Cutoff - Post-Pricing] CUTOFF EXCEEDED AFTER PRICING! " +
                        $"TenantNow: {tenantNow:yyyy-MM-dd HH:mm:ss} >= CutoffTime: {cutoffTime:yyyy-MM-dd HH:mm:ss}");
                    return BulkImportResponseUtility.AddMessageAndReturnResponse(response, "Schedule cutoff exceeded.");
                }
            }

            var jobNumbersByBookDate = jobs.GroupBy(x => x.BookDate.Date);
            foreach (var group in jobNumbersByBookDate)
            {
                var duplicates = group
                    .GroupBy(x => x.JobNumber.Trim().ToUpper())
                    .Where(x => x.Count() > 1)
                    .Select(x => x.Key);

                if (duplicates.Any())
                {
                    return BulkImportResponseUtility.AddMessageAndReturnResponse(response, $"Duplicate job number(s) in file: {string.Join(",", duplicates.Take(10))}{(duplicates.Count() > 10 ? "... and more." : string.Empty)}");
                }

                var jobNumbers = group.Select(x => x.JobNumber.Trim().ToUpper()).Distinct().ToList();
                var existing = await Context.TblBulkJobs
                    .Where(j => j.BookDate.Date == group.Key.Date && jobNumbers.Contains(j.JobNumber.Trim().ToUpper()))
                    .Select(j => j.JobNumber)
                    .ToListAsync();

                if (existing.Count != 0)
                {
                    return BulkImportResponseUtility.AddMessageAndReturnResponse(response, $"These job number(s) already exist for this date: {string.Join(",", existing.Take(10))}{(existing.Count() > 10 ? "... and more." : string.Empty)}");
                }
            }

            jobs = ratedJobs.zoneRatedJobs;
            var zoneRatedPendingItems = ratedJobs.pendingJobItems;

            if (jobs.Count != 0)
            {
                try
                {
                    // US spec M2: batch + jobs + notes + items + parent-id procs commit together or not at all.
                    await RunImportInOneTransactionAsync(Context, async () =>
                    {
                        Log.Information("({RequestMessageId})({ContactId}) Assigning Import Batch", request.MessageId, contactId);
                        var batch = new BulkImportBatch()
                        {
                            Created = DateTime.Now,
                            ContactId = contactId
                        };
                        Context.BulkImportBatches.Add(batch);
                        await Context.SaveChangesAsync();

                        jobs.ForEach(j => j.ImportId = batch.Id);
                        Log.Information("({RequestMessageId})({ContactId}) Inserting {Count} Jobs. Import Batch ID {BatchId}", request.MessageId, contactId, jobs.Count(), batch.Id);
                        // EFCore.BulkExtensions 10.0.1 is binary-incompatible with EF
                        // Core 10.0.3: TableInfo.LoadData still calls the removed
                        // IReadOnlyNavigationBase.IsCollection instance member, throwing
                        // MissingMethodException before any insert happens (P0-a). Fall
                        // back to plain EF Core AddRange + SaveChanges. Batch sizes for
                        // BulkImport are small (dozens to low hundreds of rows), so the
                        // per-row INSERT round-trip is acceptable. Triggers + check
                        // constraints still fire on the server side by default.
                        await Context.TblBulkJobs.AddRangeAsync(jobs);
                        await Context.SaveChangesAsync();

                        await InsertBulkJobDeliveryNotes(jobs, contactId);

                        var jobNumbersInBatch = new HashSet<string>(jobs.Select(j => j.JobNumber));
                        var batchPendingItems = zoneRatedPendingItems
                            .Where(p => jobNumbersInBatch.Contains(p.ParentJobNumber))
                            .ToList();
                        await InsertPendingJobItems(batchPendingItems, batch.Id);

                        if (client.CreatBulkHomeDeliveryPickupJob)
                        {
                            response.PickupJob = await GetBulkHomeDeliveryPickupJob(request.MessageId, client, (TimeSpan)(client.Schedule.StartTime ?? TimeSpan.Zero), jobs, request.PickupJob);
                        }

                        Log.Information("({RequestMessageId})({ContactId}) Inserting Jobs Completed. BatchId {BatchId}", request.MessageId, contactId, batch.Id);

                        if (jobs.Any(j => j.JobRelationshipTypeId == 19))
                        {
                            await Context.Database.ExecuteSqlRawAsync("UTL_stpJobBulk_UpdateParentID");
                        }

                        if (jobs.Any(j => j.JobRelationshipTypeId == 20 && j.JobNumber.Contains("-1")))
                        {
                            await Context.Database.ExecuteSqlRawAsync("UTL_stpBulk_UpdateParentID");
                        }
                    });
                }
                catch (Exception ex)
                {
                    Log.Error(ex, "({RequestMessageId})({ContactId}) Import rolled back, nothing was saved", request.MessageId, contactId);
                    response.Success = false;
                    response.PickupJob = null!;
                    return BulkImportResponseUtility.AddMessageAndReturnResponse(response, ImportRolledBackMessage(ex));
                }
            }

            var kmRatedJobs = ratedJobs.kmRatedJobs;
            if (kmRatedJobs.Count != 0)
            {
                response.Jobs = [.. kmRatedJobs.Select(ToReturnedJobDto)];

                response.ClientId = request.ClientId;
                response.BookDate = request.BookDate;
                response.ScheduleId = request.ScheduleId;
                response.SpeedId = request.SpeedId;

                Log.Information("({RequestMessageId})({ContactId}) contains {Count} KmRatedJobs", request.MessageId, contactId, kmRatedJobs.Count);
            }
        }
        else
        {
            var kmPendingItems = new List<PendingBulkJobItem>();
            if (_scope.MaySetCommercialFields)
            {
                // Staff: the reviewed km-rated amounts are applied as sent.
                foreach (var job in jobs)
                {
                    SplitJobAndApplyAmount(jobs, job, job.Amount, null, pendingJobItems: kmPendingItems);
                }
            }
            else
            {
                // Non-staff: this pass used to take the price straight from the
                // request (a caller could send isKmRatedJobs = true on the first
                // call and skip rating). Re-rate on the server with the same
                // pricing the first pass uses; amounts were already stripped.
                var reRated = await PriceAndSplitJobsAndReturnKmRatedJobs(
                    request.MessageId, jobs, request.ScheduleId, kmPendingJobItems: kmPendingItems);
                jobs = [.. reRated.zoneRatedJobs, .. reRated.kmRatedJobs];
                kmPendingItems.AddRange(reRated.pendingJobItems);
            }

            if (IsUsTenant() || IsAuTenant())
            {
                // A US or AU row that still has no rate is never booked: non-staff
                // rows the re-rate could not price, and staff rows sent with no
                // amount. They come back in response.Jobs with the reason, which
                // the wizard lists as not imported. NZ keeps booking every row.
                var speedIds = jobs.Select(j => j.Speed).Distinct().ToList();
                var speedNames = await Context.TucJobTypes
                    .Where(s => speedIds.Contains(s.UcjtId))
                    .ToDictionaryAsync(s => s.UcjtId, s => s.UcjtName);
                var vehicleNames = await UsVehicleNamesAsync(jobs);
                var notBooked = new List<TblBulkJob>();
                foreach (var j in jobs)
                {
                    if (_usRateErrors.ContainsKey(j)) { notBooked.Add(j); continue; }
                    if (_scope.MaySetCommercialFields && !(j.Amount > 0))
                    {
                        var speedName = speedNames.TryGetValue(j.Speed, out var n) && !string.IsNullOrWhiteSpace(n) ? n : $"speed {j.Speed}";
                        _usRateErrors[j] = UsBulkRating.NoRateMessage(speedName, j.DeliveryAddressLine7?.Trim() ?? j.ToPostCode?.ToString() ?? "(no ZIP)", UsBulkRating.VehicleName(j, vehicleNames));
                        notBooked.Add(j);
                    }
                }

                if (notBooked.Count > 0)
                {
                    var notBookedNumbers = new HashSet<string?>(notBooked.Select(j => j.JobNumber));
                    jobs = [.. jobs.Except(notBooked, ReferenceEqualityComparer.Instance).Cast<TblBulkJob>()];
                    kmPendingItems.RemoveAll(p => notBookedNumbers.Contains(p.ParentJobNumber));
                    response.Jobs = [.. notBooked.Select(ToReturnedJobDto)];
                    Log.Warning("({RequestMessageId})({ContactId}) {NotBookedCount} row(s) not booked, no rate: {Join}", request.MessageId, contactId, notBooked.Count, string.Join(",", notBooked.Select(j => j.JobNumber).Take(10)));

                    if (jobs.Count == 0)
                    {
                        // Every row was held back: nothing to insert, no empty batch.
                        response.Success = true;
                        return response;
                    }
                }
            }

            try
            {
                // US spec M2: same all-or-nothing rule as the first pass.
                await RunImportInOneTransactionAsync(Context, async () =>
                {
                    Log.Information("({RequestMessageId})({ContactId}) Assigning Import Batch", request.MessageId, contactId);
                    var batch = new BulkImportBatch()
                    {
                        Created = DateTime.Now,
                        ContactId = contactId
                    };
                    Context.BulkImportBatches.Add(batch);
                    await Context.SaveChangesAsync();

                    jobs.ForEach(j => j.ImportId = batch.Id);
                    Log.Information("({RequestMessageId})({ContactId}) Inserting {Count} Jobs. Import Batch ID {BatchId}", request.MessageId, contactId, jobs.Count(), batch.Id);
                    // EFCore.BulkExtensions 10.0.1 is binary-incompatible with EF Core
                    // 10.0.3 (P0-a: MissingMethodException on IsCollection); fall back
                    // to plain AddRange + SaveChanges. See sibling call site for
                    // full rationale.
                    await Context.TblBulkJobs.AddRangeAsync(jobs);
                    await Context.SaveChangesAsync();

                    await InsertBulkJobDeliveryNotes(jobs, contactId);

                    await InsertPendingJobItems(kmPendingItems, batch.Id);

                    if (client.CreatBulkHomeDeliveryPickupJob)
                    {
                        response.PickupJob = await GetBulkHomeDeliveryPickupJob(request.MessageId, client, (TimeSpan)(client.Schedule.StartTime ?? TimeSpan.Zero), jobs, request.PickupJob);
                    }

                    Log.Information("({RequestMessageId})({ContactId}) Inserting Jobs Completed. BatchId {BatchId}", request.MessageId, contactId, batch.Id);
                });
            }
            catch (Exception ex)
            {
                Log.Error(ex, "({RequestMessageId})({ContactId}) Import rolled back, nothing was saved", request.MessageId, contactId);
                response.Success = false;
                response.PickupJob = null!;
                return BulkImportResponseUtility.AddMessageAndReturnResponse(response, ImportRolledBackMessage(ex));
            }
        }

        response.Success = true;
        return response;

        string NzSuburb(string raw, string postCode) =>
            exactSuburb(raw)
            ?? AliasedSuburbName(suburbAliases, suburbNamesById, request.ClientId, raw, postCode)
            ?? matchSuburb(raw);

        // Steve's 4-step origin precedence (US tenant only - NZ always
        // resolves at Step 1). Local function so it can close over the
        // captured schedule / originRegion / client / suburbs.
        ResolvedRoutedOrigin ResolveRoutedOriginLocal(BulkImportJobCreateDto j)
        {
            var isUs = IsUsTenant();
            var isNz = IsNzTenant();

            // Step 1 is the schedule's Region depot. A client-origin schedule
            // skips it entirely; its origin is the client's site, resolved by
            // the RouteFromClientSite branch below. A direct-origin schedule
            // skips it too, and resolves at its own branch directly below.
            if (!clientOrigin && !directOrigin && schedule?.RegionNavigation != null)
            {
                var r = schedule.RegionNavigation;
                string nzAL5 = null;
                string nzAL7 = null;
                if (isNz)
                {
                    nzAL5 = request.ScheduleId.HasValue
                        ? (string)client.Schedule.FromSuburb
                        : NzSuburb(j.FromSuburb, j.FromPostCode);
                    nzAL7 = request.ScheduleId.HasValue
                        ? ((int?)client.Schedule.FromPostCode)?.ToString()
                        : j.FromPostCode?.Trim();
                }

                return new ResolvedRoutedOrigin
                {
                    FromCompany = r.FromCompany,
                    FromAddress = r.FromAddress,
                    FromSuburb = r.FromSuburb,
                    FromPostCode = r.FromPostCode,
                    PickUpLatitude = r.PickupLatitude?.ToString(),
                    PickUpLongitude = r.PickupLongitude?.ToString(),
                    FromGeoType = null,
                    AddressLine1 = r.FromCompany,
                    AddressLine2 = r.AddressLine2,
                    AddressLine3 = r.AddressLine3,
                    AddressLine4 = r.AddressLine4,
                    AddressLine5 = isNz ? nzAL5 : r.AddressLine5,
                    AddressLine6 = isNz ? null : r.AddressLine6,
                    AddressLine7 = isNz ? nzAL7 : r.AddressLine7,
                    AddressLine8 = r.AddressLine8
                };
            }

            // Direct origin with nothing to start from: refuse the row rather
            // than letting it fall through to the US-only Origin Location
            // fallback or to the generic "enable Route starts from client
            // site" message, neither of which is the right instruction here.
            // Same reasoning as the client-origin geocode refusal above - a
            // silently wrong run start is the failure this feature removes.
            if (directOrigin && string.IsNullOrWhiteSpace(j.FromAddress))
            {
                return new ResolvedRoutedOrigin
                {
                    Error = "This schedule is Direct, so the pickup address comes from the "
                            + "import row itself. This row has no From address, so the job would "
                            + "start in the wrong place. Map a From address column at Step 2 (on a US "
                            + "routed import, tick 'Route starts from client site' first to show the "
                            + "From columns)."
                };
            }

            // No longer gated on isUs (spec 4.4): a client-origin schedule
            // needs this branch on NZ too, and on a US tenant the behaviour is
            // unchanged because RouteFromClientSite still has to be set.
            //
            // Direct origin resolves here too (2026-10-08) and shares the
            // projection verbatim, because "the row's own From address and
            // coordinates" is exactly what it returns. It is admitted by its
            // own flag rather than by setting RouteFromClientSite, so the
            // client-site backfill further up never runs for it and the
            // client's saved site address is never substituted in.
            if ((request.RouteFromClientSite || directOrigin) && !string.IsNullOrWhiteSpace(j.FromAddress))
            {
                return new ResolvedRoutedOrigin
                {
                    FromCompany = string.IsNullOrWhiteSpace(j.FromCompany) ? null : j.FromCompany.Trim(),
                    FromAddress = j.FromAddress.Trim(),
                    FromSuburb = null,
                    FromPostCode = 0,
                    PickUpLatitude = string.IsNullOrWhiteSpace(j.FromLatitude) ? null : j.FromLatitude.Trim(),
                    PickUpLongitude = string.IsNullOrWhiteSpace(j.FromLongitude) ? null : j.FromLongitude.Trim(),
                    FromGeoType = j.FromGeoType,
                    AddressLine1 = string.IsNullOrWhiteSpace(j.FromCompany) ? null : j.FromCompany.Trim(),
                    AddressLine2 = string.IsNullOrWhiteSpace(j.FromUnit) ? null : j.FromUnit.Trim(),
                    AddressLine3 = null,
                    AddressLine4 = j.FromAddress.Trim(),
                    AddressLine5 = string.IsNullOrWhiteSpace(j.FromCity) ? null : j.FromCity.Trim(),
                    AddressLine6 = string.IsNullOrWhiteSpace(j.FromState) ? null : j.FromState.Trim(),
                    AddressLine7 = string.IsNullOrWhiteSpace(j.FromZipCode) ? null : j.FromZipCode.Trim(),
                    AddressLine8 = null
                };
            }

            // US-only fallback, unchanged: an explicitly chosen origin
            // location. Deliberately still inside isUs, because NZ has always
            // resolved at the schedule-depot step and this spec only adds the
            // client-origin path, it does not widen the US precedence chain.
            if (isUs)
            {
                if (originRegion != null)
                {
                    return new ResolvedRoutedOrigin
                    {
                        FromCompany = originRegion.FromCompany,
                        FromAddress = originRegion.FromAddress,
                        FromSuburb = null,
                        FromPostCode = 0,
                        PickUpLatitude = originRegion.PickupLatitude?.ToString(),
                        PickUpLongitude = originRegion.PickupLongitude?.ToString(),
                        FromGeoType = null,
                        AddressLine1 = originRegion.FromCompany,
                        AddressLine2 = originRegion.AddressLine2,
                        AddressLine3 = originRegion.AddressLine3,
                        AddressLine4 = originRegion.AddressLine4,
                        AddressLine5 = originRegion.AddressLine5,
                        AddressLine6 = originRegion.AddressLine6,
                        AddressLine7 = originRegion.AddressLine7,
                        AddressLine8 = originRegion.AddressLine8
                    };
                }
            }

            return new ResolvedRoutedOrigin
            {
                Error = "No origin could be resolved for this row. Pick an Origin Location at Step 2, OR tick 'Route starts from client site' and map the From Address columns."
            };
        }
    }

    /// <summary>
    /// UC-1171: what <see cref="BulkVehicleDefault.Pick"/> needs, read once per import: the vehicles
    /// this client may book (booking VehicleSizeService.Get) and the DefaultJobSize of the contact the
    /// booking page would book under (the importing contact's row for the client, else its only active
    /// contact). Only contacts whose tucClientContact is Active count, for both.
    /// </summary>
    private async Task<(IReadOnlyList<BulkVehicleSize> Sizes, string? ContactDefault)> LoadUsVehicleChoiceAsync(int clientId, int contactId)
    {
        var sizes = await Context.VehicleSizes.AsNoTracking()
            .Where(v => v.ClientId == null || v.ClientId == clientId)
            .Select(v => new BulkVehicleSize(v.VehicleSizeId, v.VehicleName, v.ClientId, v.DefaultForBooking))
            .ToListAsync();
        var contacts = await Context.TblClientContacts.AsNoTracking()
            .Where(c => c.ClientId == clientId && c.Contact.Active)
            .Select(c => new BulkClientContactDefault(c.ContactId, c.DefaultJobSize))
            .ToListAsync();
        return (BulkVehicleDefault.ForClient(sizes, clientId), BulkVehicleDefault.ContactDefaultJobSize(contacts, contactId));
    }

    /// <summary>A row handed back to the wizard (km-rated review on the first pass, not booked on the second).</summary>
    private BulkImportJobCreateDto ToReturnedJobDto(TblBulkJob j) => new BulkImportJobCreateDto()
    {
        JobNumber = j.JobNumber,
        BookDate = j.BookDate.ToString("dd/MM/yyyy"),
        FromContact = j.Contact,
        FromCompany = j.FromCompany,
        FromAddress = j.FromAddress,
        FromCity = IsNzTenant() ? j.FromSuburb : j.PickupAddressLine5,
        FromState = IsNzTenant() ? null : j.PickupAddressLine6,
        FromZipCode = IsNzTenant() ? j.FromPostCode.ToString() : j.PickupAddressLine7,
        FromSuburb = IsNzTenant() ? j.FromSuburb : null,
        FromPostCode = IsNzTenant() ? j.FromPostCode?.ToString() : null,
        FromLatitude = j.PickUpLatitude,
        FromLongitude = j.PickUpLongitude,
        FromGeoType = j.FromGeoType,
        ToCompany = j.ToCompany,
        ToAddress = j.ToAddress,
        ToCity = IsNzTenant() ? j.ToSuburb : j.DeliveryAddressLine5,
        ToState = IsNzTenant() ? null : j.DeliveryAddressLine6,
        ToZipCode = IsNzTenant() ? j.ToPostCode.ToString() : j.DeliveryAddressLine7,
        ToSuburb = IsNzTenant() ? j.ToSuburb : null,
        ToPostCode = IsNzTenant() ? j.ToPostCode?.ToString() : null,
        ToLatitude = j.DeliveryLatitude,
        ToLongitude = j.DeliveryLongitude,
        ToGeoType = j.ToGeoType,
        ToContact = j.DeliverToContact,
        ToContactPhone = j.DeliverToPhone,
        Quantity = j.Qty,
        Length = j.Length ?? 1,
        Width = j.Width ?? 1,
        Height = j.Height ?? 1,
        Weight = j.Weight ?? 1,
        ClientRefA = j.ClientRefa,
        ClientRefB = j.ClientRefb,
        OurRef = j.OurRef,
        Notes = j.Notes,
        TrackingEmail = j.TrackingEmail,
        TrackingMobile = j.TrackingMobile,
        Amount = j.Amount,
        CourierPercentageOverride = j.CourierPercentageOverride,
        // UC-1171: a US row goes back with the vehicle it was rated on, so the second pass keeps it.
        Vehicle = IsUsTenant() ? j.Size?.ToString(CultureInfo.InvariantCulture) : null,
        // US spec M1: why the row has no rate (null for NZ and rated rows).
        ErrorMessage = _usRateErrors.GetValueOrDefault(j)
    };

    // ---- geocode helpers --------------------------------------------------

    // #332: the pickup postcode / zip the import books after the server
    // geocodes the origin of on-demand pickups. The operator has no accept
    // step for the pickup, so the sheet value always wins; the geocoder only
    // fills a blank cell. ONE place to change if Steve wants the suggestion
    // applied. The truck path still overwrites the pickup postcode with the
    // geocoded one (open item for Steve, pinned by BulkTruckPreviewTests).
    public static string OriginPostCodeAfterGeocode(string sheet, string? suggested, string geocoded)
    {
        return string.IsNullOrWhiteSpace(sheet) ? (suggested ?? geocoded) : sheet;
    }

    private async Task GeocodeJobFromAddress(BulkImportJobCreateDto job, Guid messageId, int contactId)
    {
        try
        {
            var suburb = IsNzTenant() ? job.FromSuburb : job.FromCity;
            var postCode = IsNzTenant() ? job.FromPostCode : job.FromZipCode;

            if (string.IsNullOrWhiteSpace(job.FromAddress) || string.IsNullOrWhiteSpace(suburb))
            {
                Log.Warning("({MessageId})({ContactId}) [GeocodeJobFromAddress] FromAddress or suburb is empty, skipping geocoding", messageId, contactId);
                return;
            }

            var addressInfo = string.IsNullOrWhiteSpace(postCode)
                ? $"{job.FromAddress}, {suburb}"
                : $"{job.FromAddress}, {suburb}, {postCode}";
            Log.Information("({MessageId})({ContactId}) [GeocodeJobFromAddress] Geocoding from address: {AddressInfo}", messageId, contactId, addressInfo);

            var geocodeRequest = new GeocodeRequest
            {
                MessageId = messageId,
                Addresses = new List<AddressDto>
                {
                    new AddressDto
                    {
                        Address = job.FromAddress,
                        Suburb = suburb,
                        PostCode = postCode
                    }
                }
            };

            var geocodeResponse = await _addressService.Geocode(geocodeRequest);

            if (geocodeResponse.Success && geocodeResponse.Addresses?.Any() == true)
            {
                var geocodedAddress = geocodeResponse.Addresses.First();

                job.FromLatitude = geocodedAddress.Latitude;
                job.FromLongitude = geocodedAddress.Longitude;

                var sheetCode = IsNzTenant() ? job.FromPostCode : job.FromZipCode;
                var originCode = OriginPostCodeAfterGeocode(sheetCode, geocodedAddress.SuggestedPostCode, geocodedAddress.PostCode);
                if (originCode != sheetCode)
                {
                    if (!string.IsNullOrWhiteSpace(originCode))
                    {
                        Log.Information("({MessageId})({ContactId}) [GeocodeJobFromAddress] Populated missing From{Postcode}: {OriginCode}", messageId, contactId, IsNzTenant() ? "PostCode" : "ZipCode", originCode);
                    }
                }
                else if (!string.IsNullOrWhiteSpace(geocodedAddress.SuggestedPostCode) && geocodedAddress.SuggestedPostCode != sheetCode)
                {
                    Log.Information("({MessageId})({ContactId}) [GeocodeJobFromAddress] Kept sheet From{Postcode} {SheetCode}; geocoder suggested {GeocodedAddressSuggestedPostCode}", messageId, contactId, IsNzTenant() ? "PostCode" : "ZipCode", sheetCode, geocodedAddress.SuggestedPostCode);
                }

                if (IsNzTenant())
                {
                    job.FromPostCode = originCode;
                }
                else
                {
                    job.FromZipCode = originCode;
                }

                Log.Information("({MessageId})({ContactId}) [GeocodeJobFromAddress] Successfully geocoded: Lat={JobFromLatitude}, Lng={JobFromLongitude}, PostCode={JobFromPostCode}", messageId, contactId, job.FromLatitude, job.FromLongitude, job.FromPostCode ?? job.FromZipCode);
            }
            else
            {
                Log.Warning("({MessageId})({ContactId}) [GeocodeJobFromAddress] Failed to geocode address: {AddressInfo}", messageId, contactId, addressInfo);
            }
        }
        catch (Exception ex)
        {
            Log.Error(ex, "({MessageId})({ContactId}) [GeocodeJobFromAddress] Error geocoding from address: {ExMessage}", messageId, contactId, ex.Message);
        }
    }

    // Rows the server cannot place, named with what the row was given, so the
    // operator can find them. "Invalid suburb(s)." alone named nothing. Row
    // numbers count from 1 within this request, which is one depot's rows on a
    // multi-depot routed import, so the suburb and postcode are what to search
    // the sheet for. Ten rows at most, then a count.
    internal const int InvalidSuburbRowsListed = 10;

    private static string InvalidSuburbsMessage(IEnumerable<BulkImportJobCreateDto> requestJobs, List<TblBulkJob> jobs)
    {
        var sent = requestJobs.ToList();
        var problems = new List<string>();
        for (var i = 0; i < jobs.Count; i++)
        {
            var parts = new List<string>();
            if (string.IsNullOrWhiteSpace(jobs[i].FromSuburb))
            {
                parts.Add($"pickup {SuburbAndPostCode(sent[i].FromSuburb, sent[i].FromPostCode)}");
            }

            if (string.IsNullOrWhiteSpace(jobs[i].ToSuburb))
            {
                parts.Add($"delivery {SuburbAndPostCode(sent[i].ToSuburb, sent[i].ToPostCode)}");
            }

            if (parts.Count > 0)
            {
                problems.Add($"row {i + 1} {string.Join(" and ", parts)}");
            }
        }
        var listed = string.Join("; ", problems.Take(InvalidSuburbRowsListed));
        var more = problems.Count > InvalidSuburbRowsListed
            ? $" (+{problems.Count - InvalidSuburbRowsListed} more rows)"
            : string.Empty;
        return $"Invalid suburb(s): {listed}{more}.";
    }

    private static string SuburbAndPostCode(string? suburb, string? postCode)
    {
        var name = string.IsNullOrWhiteSpace(suburb) ? "suburb is blank" : $"'{suburb.Trim()}'";
        return string.IsNullOrWhiteSpace(postCode) ? name : $"{name} ({postCode.Trim()})";
    }
}
