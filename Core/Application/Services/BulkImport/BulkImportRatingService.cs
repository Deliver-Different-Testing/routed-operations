// Part 3 of 3. Pricing helpers ported from BulkService.cs:
//   - PriceAndSplitJobsAndReturnKmRatedJobs (main entry)
//   - SplitJobAndApplyAmount / InsertLinehaulJobsAndApplyAmount
//   - InsertLinehaulJobs / InsertPickupJobs / InsertDeliveryJobs
//   - GetLinehaulLegWeights / CalculatePickupBookingDateTime / CalculateLinehaulBookingDateTime
//   - GetZoneZipsForCountry / GetLocationForZip / GetLocationIdFromZipCode /
//     GetFromLatLngFromZipCode / GetStateMapping
//   - GetPickupRate / BookPickup / GetBulkHomeDeliveryPickupJob
//   - GetSuburbID_FromNameWithPostCode / GetStockSizeID
//   - GeocodePickupFromAddress
//
// This is the fattest partial - all zone / linehaul / pickup / delivery
// splitting lives here. Behaviour is kept byte-identical vs BulkImportHyper.
using Microsoft.EntityFrameworkCore;
using Microsoft.Data.SqlClient;
using Newtonsoft.Json;
using RoutedOperations.Core.Application.Dtos.BulkImport.Address;
using RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;
using RoutedOperations.Core.Application.Dtos.BulkImport.Common;
using RoutedOperations.Core.Application.Services.Pricing;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Core.Domain.Models;
using Serilog;
using System.Data;
using System.Globalization;

namespace RoutedOperations.Core.Application.Services.BulkImport;

public partial class BulkImportServiceV2
{
    // ---- pickup rate + book ----------------------------------------------

    // Non-staff never set their own pickup price or agent: WS_stpJob_Insert
    // rates the job itself when these are null. The wizard never sends them
    // (only a crafted request would), so the customer flow is unchanged.
    private void StripPickupCommercialFields(PickupJobRequest request)
    {
        if (_scope.MaySetCommercialFields)
        {
            return;
        }

        request.PickupJob.FixedAmount = null;
        request.PickupJob.AgentAmount = null;
        request.PickupJob.AgentCourierID = null;
        request.PickupJob.FuelSurchargeAmount = null;
    }

    public async Task<PickupJobRateResponse> GetPickupRate(int contactId, PickupJobRequest request)
    {
        var response = new PickupJobRateResponse(request.MessageId);

        // Price only for a client the caller may act for. Before this any
        // caller could read any client's pickup rates by sending its id.
        if (!await _scope.CanActForClientAsync(Context, contactId, request.PickupJob.ClientID))
        {
            return BulkImportResponseUtility.AddMessageAndReturnResponse(response, "Invalid client.");
        }

        if (request.PickupJob.Time.Kind == DateTimeKind.Utc)
        {
            request.PickupJob.Time = TimeZoneUtility.ConvertToTenantTime(request.PickupJob.Time, _httpContextAccessor);
            Log.Information("({RequestMessageId})({ContactId}) [GetPickupRate] Converted pickup time from UTC to tenant timezone: {PickupJobTime:yyyy-MM-dd HH:mm:ss}", request.MessageId, contactId, request.PickupJob.Time);
        }
        request.PickupJob.Quantity = (int)Math.Ceiling((decimal)request.PickupJob.Quantity / request.NumberOfVehicle);
        request.PickupJob.Weight = (Convert.ToDecimal(request.PickupJob.Weight, CultureInfo.InvariantCulture) / request.NumberOfVehicle).ToString(CultureInfo.InvariantCulture);

        var rates = await Context.UrgentRates
                    .FromSqlInterpolated($"EXEC WS_stpJobType_Rates {request.PickupJob.ClientID}, {request.VehicleSize}, {request.PickupJob.FromSuburb}, {request.PickupJob.ToSuburb}, {request.PickupJob.Weight}, 1, {request.PickupJob.Time}, null")
                    .ToListAsync();

        var priorityOrder = new[] { 1, 29, 24, 25 };
        var rate = priorityOrder
            .Select(id => rates.FirstOrDefault(r => r.JobTypeID == id && r.Rate > 0))
            .FirstOrDefault(r => r != null);
        response.Amount = request.NumberOfVehicle * rate?.Rate;

        if (response.Amount is > 0)
        {
            response.Success = true;
        }

        return response;
    }

    public async Task<PickupJobResponse> BookPickup(int contactId, PickupJobRequest request)
    {
        var response = new PickupJobResponse(request.MessageId);

        // Book only for a client the caller may act for (same rule as Import).
        if (!await _scope.CanActForClientAsync(Context, contactId, request.PickupJob.ClientID))
        {
            return BulkImportResponseUtility.AddMessageAndReturnResponse(response, "Invalid client.");
        }

        StripPickupCommercialFields(request);

        if (request.PickupJob.Time.Kind == DateTimeKind.Utc)
        {
            request.PickupJob.Time = TimeZoneUtility.ConvertToTenantTime(request.PickupJob.Time, _httpContextAccessor);
            Log.Information("({RequestMessageId})({ContactId}) [BookPickup] Converted pickup time from UTC to tenant timezone: {PickupJobTime:yyyy-MM-dd HH:mm:ss}", request.MessageId, contactId, request.PickupJob.Time);
        }

        request.PickupJob.Quantity = (int)Math.Ceiling((decimal)request.PickupJob.Quantity / request.NumberOfVehicle);
        request.PickupJob.Weight = (Convert.ToDecimal(request.PickupJob.Weight) / request.NumberOfVehicle).ToString();

        for (var i = 0; i < request.NumberOfVehicle; i++)
        {
            var jobId = new SqlParameter("@JobID", SqlDbType.Int) { Direction = ParameterDirection.Output };
            var message = new SqlParameter("@Message", SqlDbType.NVarChar, 1000) { Direction = ParameterDirection.Output };

            // Named, not positional. This call was written against the
            // pre-20250822161527 signature: that migration inserted
            // @FromStreet/@FromBuilding/@FromCompany before @FromSuburb and
            // @ToStreet/@ToBuilding/@ToCompany before @ToSuburb (plus
            // @FromCountry/@ToCountry/@PickupNotes/@DeliveryNotes), so every
            // argument from position 3 on landed one to ten slots early. The
            // port in db81507 (2026-07-24) carried the stale order across, so
            // BookPickup has never succeeded: position 7 fed ToAddress into
            // @FromPostCode int (Msg 245) and the two OUTPUT parameters sat at
            // 35/40 where the SP declares them at 45/50 (Msg 8162).
            //
            // The eight now-required address parameters follow the convention
            // the sibling on-demand inserts in BulkImportJobFactory use:
            // @FromStreet/@ToStreet take the raw address line, @FromBuilding
            // and @FromCompany are blank because PickupJobToCreateDto has no
            // unit or company field (the NZ branch passes fromExtra: "" for
            // the same reason), and @PickupNotes/@DeliveryNotes are blank on
            // both branches. @FromCountry/@ToCountry stay at their NULL
            // defaults, as the DD wrapper leaves them.
            //
            // The eleven trailing NULLs of the old call mapped to @Pickup
            // through @DeliveryState, all of which default to NULL, so they
            // are simply omitted. The final 3 was @SourceId.
            var result =
                await Context.Database.ExecuteSqlInterpolatedAsync($@"EXEC WS_stpJob_Insert
                    @BookedBy = {request.PickupJob.BookedBy},
                    @FromAddress = {request.PickupJob.FromAddress},
                    @FromStreet = {request.PickupJob.FromAddress ?? string.Empty},
                    @FromBuilding = {string.Empty},
                    @FromCompany = {string.Empty},
                    @FromSuburb = {request.PickupJob.FromSuburb},
                    @FromPostCode = {request.PickupJob.FromPostCode},
                    @Speed = {request.PickupJob.Speed},
                    @SpeedID = {request.PickupJob.SpeedID},
                    @ToAddress = {request.PickupJob.ToAddress},
                    @ToStreet = {request.PickupJob.ToAddress ?? string.Empty},
                    @ToBuilding = {string.Empty},
                    @ToCompany = {string.Empty},
                    @ToSuburb = {request.PickupJob.ToSuburb},
                    @ToPostCode = {request.PickupJob.ToPostCode},
                    @ToAddressType = {request.PickupJob.ToAddressType},
                    @ReferenceA = {request.PickupJob.ReferenceA},
                    @ReferenceB = {request.PickupJob.ReferenceB},
                    @Size = {request.VehicleSize},
                    @Weight = {request.PickupJob.Weight},
                    @Return = {request.PickupJob.Return},
                    @CourierNotes = {request.PickupJob.CourierNotes},
                    @ClientNotes = {request.PickupJob.ClientNotes},
                    @PickupNotes = {string.Empty},
                    @DeliveryNotes = {string.Empty},
                    @FromContactName = {request.PickupJob.FromContactName},
                    @FromPhoneNumber = {request.PickupJob.FromPhoneNumber},
                    @ToContactName = {request.PickupJob.ToContactName},
                    @ToPhoneNumber = {request.PickupJob.ToPhoneNumber},
                    @Type = {request.PickupJob.Type},
                    @PickUpFrom = {request.PickupJob.PickUpFrom},
                    @Quantity = {request.PickupJob.Quantity},
                    @LeaveNotHome = {request.PickupJob.LeaveNotHome},
                    @JobNotificationType = {request.PickupJob.JobNotificationType},
                    @JobNotificationEmail = {request.PickupJob.JobNotificationEmail},
                    @JobNotificationMobile = {request.PickupJob.JobNotificationMobile},
                    @ToAddressCode = {request.PickupJob.ToAddressCode},
                    @FromAddressCode = {request.PickupJob.FromAddressCode},
                    @ClientID = {request.PickupJob.ClientID},
                    @Time = {request.PickupJob.Time},
                    @Hold = {request.PickupJob.Hold},
                    @FixedAmount = {request.PickupJob.FixedAmount},
                    @JobID = {jobId} OUTPUT,
                    @AgentAmount = {request.PickupJob.AgentAmount},
                    @AgentCourierID = {request.PickupJob.AgentCourierID},
                    @FuelSurchargeAmount = {request.PickupJob.FuelSurchargeAmount},
                    @OurRef = {request.PickupJob.OurRef},
                    @Message = {message} OUTPUT,
                    @PickUpLatitude = {request.PickupJob.PickUpLatitude},
                    @PickUpLongitude = {request.PickupJob.PickUpLongitude},
                    @DeliveryLatitude = {request.PickupJob.DeliveryLatitude},
                    @DeliveryLongitude = {request.PickupJob.DeliveryLongitude},
                    @Kms = {request.PickupJob.Kms},
                    @DGClass = {request.PickupJob.DGClass},
                    @DGDocument = {request.PickupJob.DGDocument},
                    @ShopId = {request.PickupJob.ShopId},
                    @ShopRef1 = {request.PickupJob.ShopRef1},
                    @ShopRef2 = {request.PickupJob.ShopRef2},
                    @ShopRef3 = {request.PickupJob.ShopRef3},
                    @ShopRef4 = {request.PickupJob.ShopRef4},
                    @ShopRef5 = {request.PickupJob.ShopRef5},
                    @SourceId = 3");

            Log.Information("({RequestMessageId})({ContactId}) Insert Pickup Job with JobID {JobIdValue}", request.MessageId, contactId, jobId.Value);

            // A refusal comes back with no id and only @Message, and the next vehicle
            // would get the same answer, so the rest are not tried.
            if (RecordPickupBooking(response, jobId.Value, message.Value, request.NumberOfVehicle))
            {
                continue;
            }

            Log.Warning("({RequestMessageId})({ContactId}) Pickup booking refused: {Message}", request.MessageId, contactId, response.Messages[0].Message);
            break;
        }

        return response;
    }

    /// <summary>
    /// Records one WS_stpJob_Insert outcome. False when it returned no job id.
    /// The failure goes first in Messages, which is the line the modal shows. With
    /// some vehicles booked the response stays a success: those jobs exist, and a
    /// failure would invite the operator to book them again.
    /// </summary>
    public static bool RecordPickupBooking(PickupJobResponse response, object? jobId, object? message, int vehiclesRequested)
    {
        var text = message is string s && !string.IsNullOrWhiteSpace(s) ? s : null;
        if (jobId is int id and > 0)
        {
            response.JobId.Add(id);
            response.Success = true;
            if (text != null)
            {
                response.Messages.Add(new MessageDto { Message = text });
            }

            return true;
        }

        text ??= "Stored procedure returned a failure status with no error message.";
        if (response.JobId.Count > 0)
        {
            text = $"Only {response.JobId.Count} of {vehiclesRequested} vehicles were booked: {text}";
        }

        response.Messages.Insert(0, new MessageDto { Message = text });
        return false;
    }

    // ---- pricing (main entry) ---------------------------------------------

    private async Task<(List<TblBulkJob> zoneRatedJobs, List<TblBulkJob> kmRatedJobs, List<PendingBulkJobItem> pendingJobItems)> PriceAndSplitJobsAndReturnKmRatedJobs(Guid messageId, List<TblBulkJob> jobs, int? scheduleId, List<PendingBulkJobItem> kmPendingJobItems = null)
    {
        var returnJobs = new List<List<TblBulkJob>>();
        var pendingJobItems = new List<PendingBulkJobItem>();

        Log.Information("({MessageId}) Pricing {Sum} Jobs", messageId, jobs.Sum(x => x.Qty));

        var schedule = await Context.TblBulkRunSchedules
                        .FirstOrDefaultAsync(s => s.BulkRunScheduleId == scheduleId);

        // US spec M1: every US row is rated like the booking page, with no
        // ZoneRated / active-zone gate and no NZ km or zone pricing. Both
        // passes come through here, so a US row is never NZ km-rated. The
        // US checks further down are no longer reached.
        if (IsUsTenant() || IsAuTenant())
        {
            return await PriceExceleratorJobsAsync(messageId, jobs, schedule, kmPendingJobItems);
        }

        var clients = await Context.TucClients
            .Where(c => jobs.Select(j => j.ClientId).Distinct().Contains(c.UcclId))
            .Select(c => new
            {
                c.UcclId,
                AddonPercentage = c.AddonPercentage > 0 && c.AddonPercentage <= 1 ? c.AddonPercentage : null
            })
            .ToListAsync();

        var activeZonesBySchedule = await Context.BulkZoneSchedules
            .Where(x => x.Active == true && (!x.ScheduleId.HasValue || (x.ScheduleId.HasValue && x.ScheduleId == scheduleId)))
            .Select(x => new
            {
                x.Zone,
                depotId = x.ScheduleId.HasValue ? x.Schedule.Region : schedule.Region,
                ScheduleId = x.ScheduleId ?? schedule.BulkRunScheduleId,
                x.Schedule.PostcodeGroupId,
                x.Active,
                postcodes = IsUsTenant()
                                ? Context.ZoneZips
                                    .Where(z => z.ZoneNumber == x.Zone && z.ZoneName.LocationId == (x.ScheduleId.HasValue ? x.Schedule.Region : schedule.Region))
                                    .Select(z => z.Zip)
                                    .ToArray()
                                : Context.BulkZonePostcodes
                                            .Where(p => p.Zone == x.Zone && p.DepotId == (x.ScheduleId.HasValue ? x.Schedule.Region : schedule.Region) && p.PostcodeGroupId == x.Schedule.PostcodeGroupId)
                                            .Select(P => P.PostCode.ToString())
                                            .ToArray()
            })
            .ToListAsync();

        var activePostCodes = activeZonesBySchedule.SelectMany(l => l.postcodes).ToList();

        var surchargePostcodes = await Context.BulkZonePostcodeSurcharges
            .Where(c => jobs.Select(j => j.ClientId).Distinct().Contains(c.ClientId.Value) && c.Surcharge.HasValue && c.Surcharge > 0)
            .Select(x => x.PostCode)
            .ToListAsync();

        var suburbs = await Context.TucSuburbs
            .Select(s => new
            {
                s.UcsuId,
                s.UcsuName,
                s.PostCode,
                s.SiteId
            })
            .ToListAsync();

        var zoneSpeedIds = await Context.TucJobTypes
            .Where(s => s.ZoneRated == true)
            .Select(s => s.UcjtId)
            .ToListAsync();

        var stateMapping = await GetStateMapping(jobs);

        List<ZipCodeDto> zipCodes;
        var postCodeLocationMap = new Dictionary<string, int?>();

        if (IsUsTenant())
        {
            var jobPostCodes = jobs.Select(j => j.ToPostCode.ToString()).Distinct().ToList();
            var zoneZipsData = await Context.ZoneZips
                .Include(z => z.ZoneName)
                .Where(z => jobPostCodes.Contains(z.Zip) && z.ZoneName.LocationId.HasValue)
                .Select(z => new
                {
                    Id = z.ZoneZipId,
                    ZoneNumber = z.ZoneNameId,
                    Zip = z.Zip.ToString(),
                    z.ClientId,
                    z.ZoneName.LocationId
                })
                .ToListAsync();

            zipCodes =
            [
                .. zoneZipsData.Select(z => new ZipCodeDto
                {
                    Id = z.Id,
                    ZoneNumber = z.ZoneNumber,
                    Zip = z.Zip,
                    ClientId = z.ClientId
                })
            ];

            foreach (var z in zoneZipsData)
            {
                var formattedZip = AddressUtility.FormatPostCode(z.Zip);
                if (!postCodeLocationMap.ContainsKey(formattedZip))
                {
                    postCodeLocationMap[formattedZip] = z.LocationId;
                }
            }
        }
        else
        {
            var bulkZoneData = await Context.BulkZonePostcodes
                .Where(x => jobs.Select(j => j.ToPostCode).Distinct().Contains(x.PostCode) &&
                           (scheduleId == null || x.PostcodeGroupId == schedule.PostcodeGroupId))
                .Select(x => new
                {
                    x.Id,
                    ZoneNumber = x.Zone,
                    PostCode = x.PostCode.ToString(),
                    x.DepotId
                })
                .ToListAsync();

            zipCodes =
            [
                .. bulkZoneData.Select(x => new ZipCodeDto
                {
                    Id = x.Id,
                    ZoneNumber = x.ZoneNumber,
                    Zip = x.PostCode,
                    ClientId = null
                })
            ];

            foreach (var z in bulkZoneData)
            {
                var formattedPostCode = AddressUtility.FormatPostCode(z.PostCode);
                if (!postCodeLocationMap.ContainsKey(formattedPostCode))
                {
                    postCodeLocationMap[formattedPostCode] = z.DepotId;
                }
            }
        }

        // NZ zone pricing resolves each job's delivery zone through dbo.UTL_fncBulkZone_ResolveAt
        // (postcode + delivery lat/lng), the resolver booking and rating use
        // (WS_stpJob_Scheduler_Rates, WS_stpBulkScheduleJob_Insert): rating rows only (IsRatingZone = 1),
        // matched on the schedule's postcode group and depot. A postcode's own zone in a group wins;
        // a polygon placed in that group only covers a postcode that has no row in the group.
        // With tblSetting.PolygonZoneResolutionEnabled = 0 the resolver returns exactly the
        // BulkZonePostcode rows. The KM fallback below still uses zipCodes.
        // Zone and SiteId come from the row in the schedule's postcode group whose DepotId is the
        // schedule's Region, the same filter booking applies to @ToZones. Before this change the pick
        // had no depot filter, so a postcode with rows on several depots in one group could take
        // another depot's zone.
        Dictionary<TblBulkJob, List<ResolvedBulkZone>>? nzDeliveryZones = null;
        Dictionary<TblBulkJob, ResolvedBulkZone?>? nzPricingZone = null;
        var activeZones = activeZonesBySchedule
            .Select(a => new BulkZonePick.ActiveZone(a.Zone, a.depotId, a.PostcodeGroupId))
            .ToList();

        if (!IsUsTenant())
        {
            nzDeliveryZones = await ResolveNzDeliveryZonesAsync([.. jobs.Where(j => zoneSpeedIds.Contains(j.Speed))]);
            nzPricingZone = new Dictionary<TblBulkJob, ResolvedBulkZone?>(ReferenceEqualityComparer.Instance);
            foreach (var (job, rows) in nzDeliveryZones)
                nzPricingZone[job] = BulkZonePick.PricingRow(rows, scheduleId, schedule?.PostcodeGroupId, schedule?.Region, activeZones);
        }

        var zonesToPrice = jobs
            .Where(j => zoneSpeedIds.Contains(j.Speed) && IsInActiveZone(j))
            .GroupBy(j => new
            {
                BookDate = j.BookDate.Date,
                j.ClientId,
                SiteId = nzPricingZone != null
                    ? nzPricingZone.GetValueOrDefault(j)?.DepotId
                    : postCodeLocationMap.GetValueOrDefault(AddressUtility.FormatPostCode(j.ToPostCode.ToString())),
                Zone = nzPricingZone != null
                    ? nzPricingZone.GetValueOrDefault(j)?.Zone
                    : zipCodes.FirstOrDefault(x =>
                        AddressUtility.FormatPostCode(x.Zip) ==
                        AddressUtility.FormatPostCode(j.ToPostCode.ToString()))?.ZoneNumber,
                Cubic = j.Length * j.Width * j.Height,
                SpeedId = j.Speed,
                j.Size,
                BulkRunScheduleId = scheduleId,
                FromSuburbID = j.FromSuburb != null ? GetSuburbID_FromNameWithPostCode(Context, j.FromSuburb, j.FromPostCode) : 0,
                ToSuburbID = j.ToSuburb != null ? GetSuburbID_FromNameWithPostCode(Context, j.ToSuburb, j.ToPostCode) : 0,
                j.OurRef,
                ClientReferenceA = j.ClientRefa,
                ClientReferenceB = j.ClientRefb,
                Quantity = j.Qty,
                j.FromPostCode,
                j.ToPostCode,
                // Qty is nullable on TblBulkJob; coerce to 1 so a row without a
                // quantity still produces a single-item cubic/weight list rather
                // than throwing at projection time. Matches the group.Sum guard
                // at the aggregate side.
                CubicList = string.Join(", ", Enumerable.Repeat(((j.Length * j.Width * j.Height) / 1000000).ToString(), j.Qty ?? 1)),
                WeightList = string.Join(", ", Enumerable.Repeat(j.Weight, j.Qty ?? 1)),
                stockSizeID = GetStockSizeId(j.Length, j.Width, j.Height, j.Weight)
            })
            .Where(j => activeZonesBySchedule.Select(x => x.Zone).Contains(j.Key.Zone ?? 0))
            .ToList();

        var zoneRatedJobs = new List<TblBulkJob>();
        var zonePricedCount = 0;
        if (zonesToPrice.Count != 0)
        {
            foreach (var group in zonesToPrice)
            {
                decimal? amount = null;
                var zoneLinehaulRate = new List<ZoneLinehaulRate>();
                if (group.Key.SiteId.HasValue && group.Key.Zone.HasValue)
                {
                    var firstJob = group.FirstOrDefault();
                    if (firstJob != null)
                    {
                        var fromZipCode = firstJob.FromPostCode ?? 0;
                        var toZipCode = firstJob.ToPostCode ?? 0;
                        var fromState = stateMapping.GetValueOrDefault(firstJob.FromPostCode?.ToString());
                        var toState = stateMapping.GetValueOrDefault(firstJob.ToPostCode?.ToString());
                        var totalWeight = group.Sum(j => j.Weight ?? 0);
                        var quantity = group.Sum(j => j.Qty ?? 1);
                        // UC-1171: only NZ reaches here (US and AU return at PriceExceleratorJobsAsync above),
                        // and NZ never reads vehicleSizeId. US vehicles come from BulkVehicleDefault in the factory.
                        var vehicleSizeId = IsAuTenant() && firstJob.Size > 0
                            ? (int)firstJob.Size
                            : EstimateVehicleSize(firstJob.Length ?? 1, firstJob.Width ?? 1, firstJob.Height ?? 1, firstJob.Weight ?? 1);

                        decimal kms = 0;
                        if (!string.IsNullOrEmpty(firstJob.PickUpLatitude) && !string.IsNullOrEmpty(firstJob.PickUpLongitude) &&
                            !string.IsNullOrEmpty(firstJob.DeliveryLatitude) && !string.IsNullOrEmpty(firstJob.DeliveryLongitude))
                        {
                            var distance = await GetKmsAsync($"{firstJob.PickUpLatitude},{firstJob.PickUpLongitude}",
                                                           $"{firstJob.DeliveryLatitude},{firstJob.DeliveryLongitude}");
                            kms = (decimal)distance;
                        }

                        if (IsUsTenant())
                        {
                            var exceleratorRates = await Context.UrgentRates
                                .FromSqlInterpolated($"SELECT * FROM [dbo].[UTL_fncJob_ExceleratorRate] ({group.Key.ClientId}, {fromZipCode}, {fromState}, {toZipCode}, {toState}, {kms}, {totalWeight}, {quantity}, null, null, null, {group.Key.BookDate}, {vehicleSizeId}, null, null, null, null)")
                                .ToListAsync();

                            var rateForSpeed = exceleratorRates.FirstOrDefault(r => r.JobTypeID == group.Key.SpeedId);
                            if (rateForSpeed != null)
                            {
                                amount = rateForSpeed.Rate;
                            }
                            else
                            {
                                amount = exceleratorRates.FirstOrDefault()?.Rate;
                            }
                        }
                        else
                        {
                            zoneLinehaulRate = await Context.ZoneLinehaulRate
                                .FromSqlInterpolated($"select * from dbo.fncT_BulkZoneRate_WithLinehaul({group.Key.Zone}, {group.Key.ClientId}, {group.Key.SiteId}, 1, {group.Key.BookDate}, 1, 1, {group.Key.SpeedId}, {group.Key.BulkRunScheduleId}, {group.Key.FromSuburbID}, {group.Key.ToSuburbID}, 1, 0, 0, {group.Key.OurRef}, {group.Key.ClientReferenceA}, {group.Key.ClientReferenceB}, {group.Key.Quantity}, 0, {group.Key.FromPostCode}, {group.Key.ToPostCode}, {group.Key.CubicList}, {group.Key.WeightList}, {group.Key.stockSizeID})")
                                .ToListAsync();

                            amount = zoneLinehaulRate.FirstOrDefault()?.ZoneAmount;
                        }

                        if (IsUsTenant() && (schedule?.Region != group.Key.SiteId || schedule?.BookPickup == true))
                        {
                            zoneLinehaulRate = await Context.ZoneLinehaulRate
                                .FromSqlInterpolated($"select * from dbo.fncT_BulkZoneRate_WithLinehaul({group.Key.Zone}, {group.Key.ClientId}, {group.Key.SiteId}, 1, {group.Key.BookDate}, 1, 1, {group.Key.SpeedId}, {group.Key.BulkRunScheduleId}, {group.Key.FromSuburbID}, {group.Key.ToSuburbID}, 1, 0, 0, {group.Key.OurRef}, {group.Key.ClientReferenceA}, {group.Key.ClientReferenceB}, {group.Key.Quantity}, 0, {group.Key.FromPostCode}, {group.Key.ToPostCode}, {group.Key.CubicList}, {group.Key.WeightList}, {group.Key.stockSizeID})")
                                .ToListAsync();

                            amount = zoneLinehaulRate.FirstOrDefault()?.ZoneAmount ?? amount;
                        }
                    }
                }

                foreach (var job in group)
                {
                    decimal? newAmount = null;
                    // Nullable dereference guard: rows without a resolved
                    // ToPostCode never match the surcharge list, so skip the
                    // rate lookup rather than NRE.
                    if (job.ToPostCode.HasValue && surchargePostcodes.Contains(job.ToPostCode.Value))
                    {
                        var rates = await Context.ZoneRates
                            .FromSqlInterpolated($"EXEC sp_BulkZoneRate_AddPostCodeSurcharge {job.ClientId}, {job.ToPostCode}, {amount}, {job.BookDate}")
                            .ToListAsync();
                        newAmount = rates.FirstOrDefault()?.Rate;
                    }

                    if (zoneLinehaulRate.Count != 0)
                    {
                        InsertLinehaulJobsAndApplyAmount(jobs, job, zoneLinehaulRate.FirstOrDefault(), zoneRatedJobs, schedule, pendingJobItems);
                    }
                    else
                    {
                        SplitJobAndApplyAmount(jobs, job, newAmount ?? amount, zoneRatedJobs, schedule, pendingJobItems: pendingJobItems);
                    }
                }
            }
            zonePricedCount = jobs.Count(j => j.Amount.HasValue);
            Log.Information("({MessageId}) Zone pricing has completed and priced {ZonePricedCount} jobs", messageId, zonePricedCount);
        }

        var kmRatedJobs = new List<TblBulkJob>();
        var kmJobs = jobs.Where(x => !zoneRatedJobs.Contains(x)).ToList();
        if (kmJobs.Count != 0)
        {
            var ratesRequests = kmJobs
             .GroupBy(j => new
             {
                 j.Speed,
                 j.ClientId,
                 Size = j.Size == 1 ? "Bike" : j.Size == 2 ? "Car" : j.Size == 3 ? "Van" : j.Size == 4 ? "Truck" : "Car",
                 j.FromSuburb,
                 j.ToSuburb,
                 j.Weight,
                 j.BookDate,
                 Zone = zipCodes.FirstOrDefault(x =>
                     AddressUtility.FormatPostCode(x.Zip) ==
                     AddressUtility.FormatPostCode(j.ToPostCode.ToString()))?.ZoneNumber,
                 Kms = GetKmsAsync(
                     GetFromLatLngFromZipCode(zipCodes, j.ToPostCode.ToString()).Result ??
                     j.PickUpLatitude + "," + j.PickUpLongitude,
                     j.DeliveryLatitude + "," + j.DeliveryLongitude).Result
             }).ToList();

            if (ratesRequests.Count != 0)
            {
                Log.Information("({MessageId}) Standard pricing {Sum} jobs. Request required {Count}", messageId, ratesRequests.Sum(x => x.Sum(j => j.Qty)), ratesRequests.Count());
                foreach (var group in ratesRequests)
                {
                    var rates = await GetKmRatesAsync(group.Key.ClientId, group.Key.Speed, group.Key.BookDate, group.Key.Kms);

                    foreach (var job in group)
                    {
                        var selectedRate = rates
                                        .FirstOrDefault(r => (r.JobTypeID == job.Speed || (r.JobTypeID.ToString() == schedule.BulkRunScheduleId.ToString() + job.Speed.ToString().PadLeft(3, '0')))
                                                                && r.Rate > 0)?.Rate;

                        // kmPendingJobItems is null on the first pass (km rows go
                        // back for review, as before) and set only by the
                        // non-staff second pass, which saves them straight away.
                        SplitJobAndApplyAmount(kmJobs, job, selectedRate, null, schedule, pendingJobItems: kmPendingJobItems);
                    }
                }

                kmRatedJobs.AddRange(kmJobs);
                Log.Information("({MessageId}) Standard pricing completed pricing {ZonePricedCount} jobs", messageId, jobs.Count(j => j.Amount.HasValue) - zonePricedCount);
            }
        }

        Log.Information("({MessageId}) Pricing completed pricing {Count} out of {I} jobs", messageId, jobs.Count(j => j.Amount.HasValue), jobs.Count());

        return (zoneRatedJobs, kmRatedJobs, pendingJobItems);

        bool IsInActiveZone(TblBulkJob j) =>
            nzDeliveryZones == null
                ? activePostCodes.Contains(j.ToPostCode.ToString())
                : nzDeliveryZones.TryGetValue(j, out var resolvedRows)
                  && BulkZonePick.IsInActiveZone(resolvedRows, activeZones);
    }

    // ---- US rating (spec M1) ----------------------------------------------

    // Why a US row has no rate, read by the km-rated response mapping so the
    // confirm dialog shows it. Keyed by reference: one service per request.
    private readonly Dictionary<TblBulkJob, string> _usRateErrors = new(ReferenceEqualityComparer.Instance);

    /// <summary>
    /// US and AU: rate every row with DD_stpGetExceleratorRates, like the booking page.
    /// Rated rows go straight to insert (zoneRatedJobs) with Amount = the proc
    /// Rate for the row's own speed. Rows with no rate go back for review
    /// (kmRatedJobs) with Amount null and a reason in _usRateErrors. The NZ
    /// fncT_BulkZoneRate_WithLinehaul is not called for US or AU.
    /// </summary>
    private async Task<(List<TblBulkJob> zoneRatedJobs, List<TblBulkJob> kmRatedJobs, List<PendingBulkJobItem> pendingJobItems)> PriceExceleratorJobsAsync(
        Guid messageId, List<TblBulkJob> jobs, TblBulkRunSchedule? schedule, List<PendingBulkJobItem>? kmPendingJobItems)
    {
        var isAu = IsAuTenant();

        // The booking page picks its engine from tblSetting.UsesUrgentRating, not
        // country. An AU tenant flagged Urgent-rated would be priced differently
        // there, so send every row back for review with the reason rather than
        // quietly pricing it on the Excelerator proc.
        if (isAu && await Context.TblSettings.AsNoTracking().AnyAsync(s => s.UsesUrgentRating))
        {
            Log.Warning("({MessageId}) AU rating: tblSetting.UsesUrgentRating is set, so the booking page uses Urgent rating; {JobsCount} jobs go back for review", messageId, jobs.Count);
            var held = new List<TblBulkJob>();
            foreach (var job in jobs)
            {
                SplitJobAndApplyAmount(jobs, job, null, null!, schedule, pendingJobItems: kmPendingJobItems!);
                job.Amount = null;
                _usRateErrors[job] = "This tenant is set to Urgent rating, which bulk upload does not price for Australia yet.";
                held.Add(job);
            }
            return ([], held, []);
        }

        UsRateOrigin? region = null;
        if (schedule?.Region is { } regionId)
        {
            var r = await Context.TblBulkRegions
                .Where(x => x.BulkRegionId == regionId)
                .Select(x => new { x.PickupLatitude, x.PickupLongitude, x.AddressLine6, x.AddressLine7, x.FromPostCode })
                .FirstOrDefaultAsync();
            if (r != null)
            {
                region = new UsRateOrigin(
                    r.PickupLatitude?.ToString(CultureInfo.InvariantCulture),
                    r.PickupLongitude?.ToString(CultureInfo.InvariantCulture),
                    UsBulkRating.ParseZip(r.AddressLine7) ?? (r.FromPostCode > 0 ? r.FromPostCode : null),
                    r.AddressLine6);
            }
        }

        var speedIds = jobs.Select(j => j.Speed).Distinct().ToList();
        var speedNames = await Context.TucJobTypes
            .Where(s => speedIds.Contains(s.UcjtId))
            .ToDictionaryAsync(s => s.UcjtId, s => s.UcjtName);
        var vehicleNames = await UsVehicleNamesAsync(jobs);

        var outcomes = await UsBulkRating.RateAsync(
            jobs, region, speedNames,
            // AU state codes are not US ones ("WA" is Western Australia, not Washington): pass them through.
            isAu ? UsBulkRating.StatePassThrough : UsBulkRating.StateName,
            isAu ? GetKmAsync : GetUsMilesAsync,
            GetExceleratorRatesAsync,
            zipOptional: isAu,
            // AU dimensions are cm like NZ; the Excelerator proc takes cubic metres for them.
            metric: isAu,
            vehicleNames: vehicleNames);

        // schedule is null on the on-demand path (no ScheduleId, OriginLocationId
        // only). The split then leaves ScheduleId / ScheduleName null and the
        // region origin stays null, so distance uses the row's own pickup point.
        var rated = new List<TblBulkJob>();
        var unrated = new List<TblBulkJob>();
        var pendingJobItems = new List<PendingBulkJobItem>();
        foreach (var job in jobs)
        {
            var outcome = outcomes[job];
            if (outcome.Rate is { } rate)
            {
                // Keep the split rules and pending items, then make the amount
                // the proc Rate: the proc already prices the whole quantity.
                SplitJobAndApplyAmount(jobs, job, rate, rated, schedule, pendingJobItems: pendingJobItems);
                job.Amount = rate;
                _usRateErrors.Remove(job);
            }
            else
            {
                // Same handling as an unpriced NZ km row: items only on the
                // non-staff second pass, which saves straight away.
                SplitJobAndApplyAmount(jobs, job, null, null!, schedule, pendingJobItems: kmPendingJobItems!);
                job.Amount = null;
                _usRateErrors[job] = outcome.Error ?? UsBulkRating.NoRateMessage($"speed {job.Speed}", job.DeliveryAddressLine7 ?? string.Empty, UsBulkRating.VehicleName(job, vehicleNames));
                unrated.Add(job);
                Log.Warning("({MessageId}) {Au} rating: {UsRateError} (job {JobJobNumber})", messageId, isAu ? "AU" : "US", _usRateErrors[job], job.JobNumber);
            }
        }

        Log.Information("({MessageId}) {Au} rating priced {RatedCount} of {JobsCount} jobs; {UnratedCount} go back for review", messageId, isAu ? "AU" : "US", rated.Count, jobs.Count, unrated.Count);
        return (rated, unrated, pendingJobItems);
    }

    /// <summary>
    /// UC-1171: vehicle names for the US "No rate ... on (vehicle)" message, keyed by the rows'
    /// Size. Null for AU, whose message is unchanged.
    /// </summary>
    private async Task<IReadOnlyDictionary<int, string>?> UsVehicleNamesAsync(IEnumerable<TblBulkJob> jobs)
    {
        if (!IsUsTenant())
        {
            return null;
        }

        var ids = jobs.Where(j => j.Size.HasValue).Select(j => j.Size!.Value).Distinct().ToList();
        if (ids.Count == 0)
        {
            return null;
        }

        return await Context.VehicleSizes.AsNoTracking()
            .Where(v => ids.Contains(v.VehicleSizeId))
            .ToDictionaryAsync(v => v.VehicleSizeId, v => v.VehicleName ?? string.Empty);
    }

    /// <summary>
    /// dbo.DD_stpGetExceleratorRates with all 23 parameters named, the same
    /// call text the WebAPI booking page uses. Constants as the booking page
    /// sends them: no pallets / stop-offs / wait times, not dangerous goods,
    /// no dry ice, DimensionsType NULL. Needs EXECUTE for InternetUser
    /// (migration 20261130160000_GrantInternetUser_UsBulkImportRating).
    /// Virtual so tests can stand in for the database.
    /// </summary>
    protected virtual async Task<IReadOnlyList<ExceleratorRateRow>> GetExceleratorRatesAsync(ExceleratorRateRequest r)
    {
        object[] parameters =
        [
            new SqlParameter("@ClientID", SqlDbType.Int) { Value = r.ClientId },
            new SqlParameter("@FromZipCode", SqlDbType.Int) { Value = r.FromZipCode },
            new SqlParameter("@FromState", SqlDbType.NVarChar, 200) { Value = (object?)r.FromState ?? DBNull.Value },
            Dec("@FromLat", r.FromLat),
            Dec("@FromLong", r.FromLong),
            new SqlParameter("@ToZipCode", SqlDbType.Int) { Value = r.ToZipCode },
            new SqlParameter("@ToState", SqlDbType.NVarChar, 200) { Value = (object?)r.ToState ?? DBNull.Value },
            Dec("@ToLat", r.ToLat),
            Dec("@ToLong", r.ToLong),
            Dec("@TotalDistance", r.TotalDistance),
            Dec("@TotalWeight", r.TotalWeight),
            new SqlParameter("@Quantity", SqlDbType.Int) { Value = r.Quantity },
            Dec("@Cubic", r.Cubic),
            new SqlParameter("@TotalPallets", SqlDbType.Int) { Value = DBNull.Value },
            new SqlParameter("@ExtraStopOffs", SqlDbType.Int) { Value = DBNull.Value },
            new SqlParameter("@DateTime", SqlDbType.DateTime) { Value = r.DateTime },
            new SqlParameter("@VehicleSizeID", SqlDbType.Int) { Value = r.VehicleSizeId },
            new SqlParameter("@DangerousGoods", SqlDbType.Bit) { Value = false },
            Dec("@DryIceWeight", 0m),
            new SqlParameter("@PickupWaitTime", SqlDbType.Int) { Value = DBNull.Value },
            new SqlParameter("@DeliveryWaitTime", SqlDbType.Int) { Value = DBNull.Value },
            new SqlParameter("@DimensionsType", SqlDbType.Int) { Value = DBNull.Value },
            new SqlParameter("@CubicList", SqlDbType.NVarChar, 400) { Value = r.CubicList }
        ];

        return await Context.Database.SqlQueryRaw<ExceleratorRateRow>(
            "EXEC [dbo].[DD_stpGetExceleratorRates] @ClientID = @ClientID, @FromZipCode = @FromZipCode, @FromState = @FromState, @FromLat = @FromLat, @FromLong = @FromLong, @ToZipCode = @ToZipCode, @ToState = @ToState, @ToLat = @ToLat, @ToLong = @ToLong, @TotalDistance = @TotalDistance, @TotalWeight = @TotalWeight, @Quantity = @Quantity, @Cubic = @Cubic, @TotalPallets = @TotalPallets, @ExtraStopOffs = @ExtraStopOffs, @DateTime = @DateTime, @VehicleSizeID = @VehicleSizeID, @DangerousGoods = @DangerousGoods, @DryIceWeight = @DryIceWeight, @PickupWaitTime = @PickupWaitTime, @DeliveryWaitTime = @DeliveryWaitTime, @DimensionsType = @DimensionsType, @CubicList = @CubicList",
            parameters).ToListAsync();

        static SqlParameter Dec(string name, decimal value) =>
            new(name, SqlDbType.Decimal) { Precision = 18, Scale = 4, Value = value };
    }

    /// <summary>
    /// Road miles between two "lat,lng" points, as WebAPI GetDistanceAsync(miles: true):
    /// HERE car sections only, under 1000 m = 1 mile. Null when HERE returns no route.
    /// Virtual so tests can stand in for HERE.
    /// </summary>
    protected virtual async Task<int?> GetUsMilesAsync(string fromLatLng, string toLatLng) =>
        await GetCarMetersAsync(fromLatLng, toLatLng) is { } m ? UsBulkRating.MilesFromCarMeters(m) : null;

    /// <summary>
    /// Road km between two "lat,lng" points, as WebAPI GetDistanceAsync(miles: false)
    /// (what the booking page uses for NZ and AU): HERE car sections only, under
    /// 1000 m = 1 km. Null when HERE returns no route. Virtual so tests can stand in for HERE.
    /// </summary>
    protected virtual async Task<int?> GetKmAsync(string fromLatLng, string toLatLng) =>
        await GetCarMetersAsync(fromLatLng, toLatLng) is { } m ? UsBulkRating.KmFromCarMeters(m) : null;

    private async Task<float?> GetCarMetersAsync(string fromLatLng, string toLatLng)
    {
        var response = await GetHereMapKmsFromAddress(fromLatLng, toLatLng);
        if (response?.routes == null || response.routes.Count == 0)
        {
            return null;
        }

        float totalMeters = 0;
        for (var i = 0; i < response.routes[0]?.sections.Count; i++)
        {
            if (response.routes[0]?.sections[i].transport.mode == "car")
            {
                totalMeters += response.routes[0]?.sections[i].summary.length ?? 0;
            }
        }
        return totalMeters;
    }

    /// <summary>NZ km rates, the unchanged WS_stpJobType_KmRates call. Virtual so tests can see it is made.</summary>
    protected virtual Task<List<UrgentRate>> GetKmRatesAsync(int clientId, int speed, DateTime bookDate, double kms) =>
        Context.UrgentRates
            .FromSqlInterpolated($"EXEC WS_stpJobType_KmRates {clientId}, {speed}, {bookDate}, {kms}, 1, 1")
            .ToListAsync();

    // ---- home delivery pickup ---------------------------------------------

    private async Task<PickupJobToCreateResponse> GetBulkHomeDeliveryPickupJob(Guid messageId, dynamic client, TimeSpan scheduleStartTime, List<TblBulkJob> jobs, PickupJobRequest request)
    {
        var response = new PickupJobToCreateResponse();

        var weight = jobs.Sum(j => j.Weight);
        var qty = jobs.Sum(j => j.Qty);

        if (request is { PickupJob: not null })
        {
            request.PickupJob.Quantity += qty;
        }
        else
        {
            string clientAddress = client.UcclAddress;
            int? clientSuburbId = client.UcclSuburbId;
            string clientPostCode = client.UcclPostCode;
            string clientLatitude = client.Latitude?.ToString();
            string clientLongitude = client.Longitude?.ToString();

            string fromSuburb = null;
            if (clientSuburbId.HasValue)
            {
                var suburb = await Context.TucSuburbs.FirstOrDefaultAsync(x => x.UcsuId == clientSuburbId.Value);
                fromSuburb = suburb?.UcsuName;
            }

            response = jobs
                    .Select(j => new PickupJobToCreateResponse()
                    {
                        NumberOfVehicles =
                        [
                            new AngularOption { label = "1", value = "1" },
                            new AngularOption { label = "2", value = "2" },
                            new AngularOption { label = "3", value = "3" }
                        ],
                        VehicleSizes =
                        [
                            new AngularOption { label = "Car (L 1.5m, H 0.73m, W 0.9m)", value = "Car" },
                            new AngularOption { label = "Van (L 2.4m, H 1.10m, W 1.1m)", value = "Van" }
                        ],
                        PickupJob = new PickupJobToCreateDto()
                        {
                            BookedBy = j.Contact,
                            FromAddress = clientAddress,
                            FromSuburb = fromSuburb,
                            FromPostCode = Convert.ToInt32(clientPostCode),
                            Speed = "60",
                            SpeedID = 1,
                            ToAddress = "17 Saleyards Road",
                            ToSuburb = "Otahuhu",
                            ToPostCode = 1062,
                            ReferenceA = j.ClientRefa,
                            ReferenceB = j.ClientRefb,
                            Size = "Car",
                            Weight = weight.ToString(),
                            ClientNotes = j.Notes,
                            FromContactName = j.Contact,
                            ToContactName = j.DeliverToContact,
                            ToPhoneNumber = j.DeliverToPhone,
                            Type = "PICKUP",
                            Quantity = qty,
                            ClientID = j.ClientId,
                            // TODO: replace hard-coded -2 hours with configurable BulkPickupMinutesBeforeSchedule
                            Time = DateTime.SpecifyKind(j.BookDate.Date.AddTicks(scheduleStartTime.Ticks).AddHours(-2), j.BookDate.Kind),
                            OurRef = "PU",
                            PickUpLatitude = clientLatitude,
                            PickUpLongitude = clientLongitude,
                            DeliveryLatitude = "-36.939340000",
                            DeliveryLongitude = "174.832840000"
                        }
                    }).FirstOrDefault();
        }

        Log.Information("({MessageId}) ClientPickupJobToCreate Object created {SerializeObject} ", messageId, JsonConvert.SerializeObject(response));
        return response;
    }

    // ---- split / apply amount --------------------------------------------

    /// <summary>
    /// NZ: delivery-end rating zones per job from dbo.UTL_fncBulkZone_ResolveAt, one round trip for the batch.
    /// Coordinates that do not parse or are out of range are sent as NULL (postcode-only lookup).
    /// </summary>
    private async Task<Dictionary<TblBulkJob, List<ResolvedBulkZone>>> ResolveNzDeliveryZonesAsync(List<TblBulkJob> jobs)
    {
        var result = new Dictionary<TblBulkJob, List<ResolvedBulkZone>>(ReferenceEqualityComparer.Instance);
        foreach (var j in jobs)
            result[j] = [];
        var inputs = jobs
            .Select((j, i) => new { i, p = j.ToPostCode, a = BulkZonePick.ParseCoordinate(j.DeliveryLatitude, 90m), o = BulkZonePick.ParseCoordinate(j.DeliveryLongitude, 180m) })
            .Where(x => x.p.HasValue)
            .ToList();
        if (inputs.Count == 0)
        {
            return result;
        }

        var rows = await Context.Database
            .SqlQueryRaw<ResolvedBulkZone>(
                @"SELECT j.i AS JobIndex, r.DepotId, r.PostcodeGroupId, r.Zone
                  FROM OPENJSON(@jobs) WITH (i int '$.i', p int '$.p', a decimal(18,9) '$.a', o decimal(18,9) '$.o') j
                  CROSS APPLY dbo.UTL_fncBulkZone_ResolveAt(j.p, j.a, j.o) r
                  WHERE r.IsRatingZone = 1",
                new SqlParameter("@jobs", SqlDbType.NVarChar, -1) { Value = JsonConvert.SerializeObject(inputs) })
            .ToListAsync();

        foreach (var row in rows)
            result[jobs[row.JobIndex]].Add(row);

        return result;
    }


    /// <summary>sp_BulkZoneRate_AdditionalSpecialRate for a multi-item row. Virtual so tests can count calls.</summary>
    protected virtual decimal? GetAdditionalSpecialRate(TblBulkJob job) =>
        Context.ZoneRates
            .FromSqlInterpolated($"EXEC sp_BulkZoneRate_AdditionalSpecialRate {job.ClientId}, {job.Speed}, {job.BookDate}, 1, 1, {job.OurRef}, {job.ClientRefa}, {job.ClientRefb}, {job.Qty}")
            .ToList()
            .FirstOrDefault()?.Rate;

    private void SplitJobAndApplyAmount(List<TblBulkJob> jobs, TblBulkJob job, decimal? amount, List<TblBulkJob>? splitJobs, TblBulkRunSchedule? schedule = null, ZoneLinehaulRate? zoneRates = null, List<PendingBulkJobItem>? pendingJobItems = null)
    {
        var addonPercentage = 0M;
        decimal? specialAddtionalAmount;

        if (amount is <= 0)
        {
            amount = null;
        }

        if (job.Qty < 2)
        {
            // JobNumber is nullable when the operator used the "Autogenerate"
            // batch option and this row is being priced BEFORE the SP assigns
            // its number. A null number can't be a multi-box, so short-circuit
            // safely instead of NRE on Contains / Split / StartsWith.
            var jobNumberSafe = job.JobNumber ?? string.Empty;
            if (jobNumberSafe.Contains("-") && jobs.Count(j => (j.JobNumber ?? string.Empty).StartsWith($"{jobNumberSafe.Split("-")[0]}-")) > 1)
            {
                job.Multibox = true;
            }

            job.Amount = job.Multibox == true && amount.HasValue && jobNumberSafe.Contains("-") && !jobNumberSafe.EndsWith("-1") && jobs.Any(j => j.JobNumber == $"{jobNumberSafe.Split("-")[0]}-1")
                ? Math.Round(amount.Value * 0.80M, 2, MidpointRounding.AwayFromZero)
                : amount;
            job.SourceId = 3;

            pendingJobItems?.Add(new PendingBulkJobItem
            {
                ParentJobNumber = job.JobNumber,
                ItemId = 0,
                Items = 1,
                Weight = (double?)job.Weight,
                Length = (double?)job.Length,
                Height = (double?)job.Height,
                Depth = (double?)job.Width,
                Cubic = null,
                Notes = job.Notes,
                Barcode = $"{job.JobNumber}-1"
            });

            splitJobs?.Add(job);
            return;
        }
        else
        {
            // US and AU: DD_stpGetExceleratorRates already priced the whole quantity
            // and PriceExceleratorJobsAsync overwrites job.Amount with it, so the NZ
            // additional-item proc is not asked (it has no US or AU rate data).
            specialAddtionalAmount = IsUsTenant() || IsAuTenant() ? null : GetAdditionalSpecialRate(job);

            if (specialAddtionalAmount == null)
            {
                addonPercentage = ResolveAddOnPercentageLegacyBulkSplit(jobs, job);
            }
        }

        var summedTotal = 0M;
        for (var i = 1; i <= job.Qty; i++)
        {
            var itemAmount = i > 1
                ? specialAddtionalAmount ?? (amount.HasValue ? Math.Round(amount.Value * addonPercentage, 2, MidpointRounding.AwayFromZero) : amount)
                : amount;

            if (itemAmount.HasValue)
            {
                summedTotal += itemAmount.Value;
            }

            pendingJobItems?.Add(new PendingBulkJobItem
            {
                ParentJobNumber = job.JobNumber,
                ItemId = i - 1,
                Items = 1,
                Weight = (double?)job.Weight,
                Length = (double?)job.Length,
                Height = (double?)job.Height,
                Depth = (double?)job.Width,
                Cubic = null,
                Notes = job.Notes,
                Barcode = $"{job.JobNumber}-{i}"
            });
        }

        job.Barcode = job.JobNumber;
        job.Amount = zoneRates?.TotalAmount ?? (summedTotal > 0 ? summedTotal : amount);
        job.Multibox = true;
        job.SourceId = 3;
        job.ScheduleId = schedule?.BulkRunScheduleId;
        job.ScheduleName = schedule?.Name;

        splitJobs?.Add(job);
    }

    /// <summary>
    /// Additional item percentage for the multi-item split in SplitJobAndApplyAmount,
    /// which can set the parent job.Amount (zoneRates null: km-priced jobs and the
    /// zone path with no linehaul rate). Kept exactly as develop (eace92a) to avoid
    /// changing non-linehaul parent amounts under UC #1115: client + speed row of ANY
    /// client x ANY speed in the batch (no "above 0" filter), else the client's own
    /// when 0 &lt; x &lt;= 1, else the speed's, else the default. The batch-wide lookup is
    /// a known pre-existing issue raised separately. Do not route this through
    /// LinehaulLegPricing.ResolveAddOnPercentage (the SQL rule, linehaul legs only).
    /// </summary>
    public decimal ResolveAddOnPercentageLegacyBulkSplit(List<TblBulkJob> jobs, TblBulkJob job)
    {
        var clientAvailableSpeed = Context.TblClientAvailableSpeeds
                                .FirstOrDefault(s => jobs.Select(j => j.ClientId).Distinct().Contains(s.ClientId) && jobs.Select(j => j.Speed).Distinct().Contains(s.SpeedId) && s.Active == true && s.UseSchedules == true);
        var clientAvailableSpeedAddonPercentage = clientAvailableSpeed?.AddonPercentage;

        if (clientAvailableSpeedAddonPercentage != null)
        {
            return clientAvailableSpeedAddonPercentage.Value;
        }

        var clients = Context.TucClients
            .Where(c => c.UcclId == job.ClientId)
            .Select(c => new
            {
                c.UcclId,
                AddonPercentage = c.AddonPercentage > 0 && c.AddonPercentage <= 1 ? c.AddonPercentage : null
            })
            .ToList();

        // SplitJobAndApplyAmount is a sync method; use the sync EF
        // API instead of blocking on .Result which risks deadlock
        // under sync-context schedulers and starves the thread pool.
        var speed = Context.TucJobTypes.FirstOrDefault(s => s.UcjtId == job.Speed);
        var speedAddonPercentage = speed?.AddonPercentage;

        // Client row may not exist (soft-deleted between validate
        // + price, or a race on tenant contact-perm). Fall back
        // to speed default -> env/appsettings -> constant.
        var clientAddon = clients.FirstOrDefault()?.AddonPercentage;
        return clientAddon ?? (speedAddonPercentage ?? LinehaulLegPricing.DefaultAddOnPercentage());
    }

    private void InsertLinehaulJobsAndApplyAmount(List<TblBulkJob> jobs, TblBulkJob job, ZoneLinehaulRate? zoneRates, List<TblBulkJob> splitJobs, TblBulkRunSchedule? schedule = null, List<PendingBulkJobItem> pendingJobItems = null)
    {
        var client = Context.TucClients.FirstOrDefault(c => jobs.Select(j => j.ClientId).Distinct().Contains(c.UcclId));
        var amount = zoneRates?.ZoneAmount;

        if (amount is <= 0)
        {
            amount = null;
        }

        // schedule can legitimately be null: on-demand batches pass null and
        // routed batches with an invalid schedule id also reach here via a
        // failed FirstOrDefaultAsync. When schedule is missing there is no
        // pickup or linehaul to expand, so fall straight through to the
        // per-job split path.
        if (schedule == null)
        {
            SplitJobAndApplyAmount(jobs, job, amount, splitJobs, schedule, zoneRates, pendingJobItems);
            return;
        }

        var hasPickup = schedule.BookPickup is true;
        var hasLinehaul = Context.TblBulkScheduleLinehauls.Any(l => l.BulkRunScheduleId == schedule.BulkRunScheduleId && (l.Active ?? false) == true);

        var insertParentJob = hasPickup || hasLinehaul;

        if (!insertParentJob)
        {
            SplitJobAndApplyAmount(jobs, job, amount, splitJobs, schedule, zoneRates, pendingJobItems);
        }
        else
        {
            if (schedule.BookPickup ?? false)
            {
                InsertPickupJobs(jobs, job, zoneRates, splitJobs, schedule, client);
            }

            if (hasLinehaul)
            {
                InsertLinehaulJobs(jobs, job, zoneRates, splitJobs, schedule, client);
            }

            InsertDeliveryJobs(jobs, job, zoneRates, splitJobs, schedule, client);

            job.Amount = zoneRates?.TotalAmount;
            job.Multibox = false;
            job.SourceId = 3;
            job.JobRelationshipTypeId = 19;
            job.ScheduleId = schedule?.BulkRunScheduleId;
            job.ScheduleName = schedule?.Name;

            for (var i = 1; i <= job.Qty; i++)
            {
                pendingJobItems?.Add(new PendingBulkJobItem
                {
                    ParentJobNumber = job.JobNumber,
                    ItemId = i - 1,
                    Items = 1,
                    Weight = (double?)job.Weight,
                    Length = (double?)job.Length,
                    Height = (double?)job.Height,
                    Depth = (double?)job.Width,
                    Cubic = null,
                    Notes = job.Notes,
                    Barcode = $"{job.JobNumber}-{i}"
                });
            }

            splitJobs?.Add(job);
        }
    }

    private void InsertLinehaulJobs(List<TblBulkJob> jobs, TblBulkJob job, ZoneLinehaulRate zoneRates, List<TblBulkJob> splitJobs, TblBulkRunSchedule schedule, TucClient client)
    {
        var linehaulDetails = Context.TblBulkScheduleLinehauls.Where(l => l.BulkRunScheduleId == schedule.BulkRunScheduleId && l.Active.HasValue && l.Active == true).ToList();

        // UC #1115 M3: split weights = what each leg charges for this booking.
        var mfv = GetLinehaulMfv(job.ClientId, job.BookDate, job.Speed, job.Size);
        var legWeights = GetLinehaulLegWeights(linehaulDetails, job, schedule, zoneRates.ZoneBaseAmount, mfv);
        var linehaulSumAmount = zoneRates.LinehaulSumAmount ?? legWeights.Sum();
        var legSplit = SplitLinehaulSum(linehaulSumAmount, legWeights);

        var jobNumberStartCount = 1;
        foreach (var linehaul in linehaulDetails)
        {
            var linehaulFrom = Context.TblBulkRegions.Where(r => r.BulkRegionId == linehaul.FromDepotId && r.Active == true)
                                .Select(r => new LinehaulAddressDto()
                                {
                                    Company = r.FromCompany,
                                    Address = r.FromCompany + " " + r.Name + " Depot: " + r.FromAddress,
                                    Suburb = r.FromSuburb,
                                    SuburbID = 0,
                                    PostCode = r.FromPostCode,
                                    PickUpLatitude = r.PickupLatitude,
                                    PickUpLongitude = r.PickupLongitude
                                }).FirstOrDefault();
            var linehaulTo = Context.TblBulkRegions.Where(r => r.BulkRegionId == linehaul.ToDepotId && r.Active == true)
                                .Select(r => new LinehaulAddressDto()
                                {
                                    Company = r.FromCompany,
                                    Address = r.FromCompany + " " + r.Name + " Depot: " + r.FromAddress,
                                    Suburb = r.FromSuburb,
                                    SuburbID = 0,
                                    PostCode = r.FromPostCode,
                                    PickUpLatitude = r.PickupLatitude,
                                    PickUpLongitude = r.PickupLongitude
                                })
                                .FirstOrDefault();

            if (linehaulFrom != null && !string.IsNullOrEmpty(linehaulFrom.Suburb))
            {
                linehaulFrom.SuburbID = GetSuburbID_FromNameWithPostCode(Context, linehaulFrom.Suburb, linehaulFrom.PostCode);
            }
            if (linehaulTo != null && !string.IsNullOrEmpty(linehaulTo.Suburb))
            {
                linehaulTo.SuburbID = GetSuburbID_FromNameWithPostCode(Context, linehaulTo.Suburb, linehaulTo.PostCode);
            }

            if (linehaul.FromClientAddress ?? false)
            {
                linehaulFrom = new LinehaulAddressDto()
                {
                    Company = client.UcclLegalName,
                    Address = client.UcclAddress,
                    // Suburb lookup may return null when the client's suburb id
                    // points at a row that has since been merged / retired.
                    // Fall back to the raw client suburb nav name instead of NRE.
                    Suburb = Context.TucSuburbs.FirstOrDefault(x => x.UcsuId == client.UcclSuburbId)?.UcsuName
                             ?? client.UcclSuburb?.UcsuName,
                    SuburbID = client.UcclSuburbId ?? client.UcclSuburb?.UcsuId ?? 0,
                    PostCode = Convert.ToInt32(client.UcclPostCode),
                    PickUpLatitude = client.Latitude,
                    PickUpLongitude = client.Longitude
                };
            }

            var linehaulRun = Context.TblbulkLinehaulRuns.FirstOrDefault(r => r.Id == linehaul.LinehaulRunId);

            var linehaulJobNumber = $"{job.JobNumber}LH{jobNumberStartCount}";
            var linehaulBookingDateTime = CalculateLinehaulBookingDateTime(job.BookTime, linehaul.DepartureAdvanceDays, linehaul.WeekDay);
            var linehaulBookingTime = linehaulBookingDateTime;
            // StartTime is TimeOnly? on TblbulkLinehaulRun. Only override the
            // booking wall-clock when the run actually has one configured;
            // otherwise fall through to the computed CalculateLinehaulBookingDateTime.
            if (linehaulRun is { StartTime: not null })
            {
                linehaulBookingTime = linehaulBookingDateTime.Date.Add(linehaulRun.StartTime.Value.ToTimeSpan());
            }

            var summedAmount = legSplit[linehaulDetails.IndexOf(linehaul)];

            jobs.Insert(jobs.IndexOf(job) + 1, new TblBulkJob()
            {
                JobNumber = linehaulJobNumber,
                BookDate = linehaulBookingDateTime.Date,
                BookTime = linehaulBookingTime,
                Speed = 126,
                ClientId = job.ClientId,
                ClientCode = job.ClientCode,
                Contact = job.Contact,
                FromCompany = linehaulFrom.Company,
                FromAddress = linehaulFrom.Address,
                FromSuburb = linehaulFrom.Suburb,
                FromPostCode = linehaulFrom.PostCode,
                // Nullable decimal -> string: emit null (not "") when the depot
                // has no coords configured, so downstream distance / rating
                // helpers can string.IsNullOrWhiteSpace() them cleanly instead
                // of racing an empty-string parse.
                PickUpLatitude = linehaulFrom.PickUpLatitude?.ToString(CultureInfo.InvariantCulture),
                PickUpLongitude = linehaulFrom.PickUpLongitude?.ToString(CultureInfo.InvariantCulture),
                FromGeoType = job.FromGeoType,
                DeliverToContact = job.DeliverToContact,
                DeliverToPhone = job.DeliverToPhone,
                ToCompany = linehaulTo.Company,
                ToAddress = linehaulTo.Address,
                ToSuburb = linehaulTo.Suburb,
                ToPostCode = linehaulTo.PostCode,
                DeliveryLatitude = linehaulTo.PickUpLatitude?.ToString(CultureInfo.InvariantCulture),
                DeliveryLongitude = linehaulTo.PickUpLongitude?.ToString(CultureInfo.InvariantCulture),
                ToGeoType = job.ToGeoType,
                PickupAddressLine1 = linehaulFrom.Company,
                PickupAddressLine2 = linehaulFrom.Address,
                PickupAddressLine3 = null,
                PickupAddressLine4 = null,
                PickupAddressLine5 = linehaulFrom.Suburb,
                PickupAddressLine6 = null,
                PickupAddressLine7 = linehaulFrom.PostCode.ToString(),
                PickupAddressLine8 = null,
                DeliveryAddressLine1 = linehaulTo.Company,
                DeliveryAddressLine2 = linehaulTo.Address,
                DeliveryAddressLine3 = null,
                DeliveryAddressLine4 = null,
                DeliveryAddressLine5 = linehaulTo.Suburb,
                DeliveryAddressLine6 = null,
                DeliveryAddressLine7 = linehaulTo.PostCode.ToString(),
                DeliveryAddressLine8 = null,
                Size = job.Size,
                Length = job.Length,
                Width = job.Width,
                Height = job.Height,
                Weight = job.Weight,
                ClientRefa = job.ClientRefa,
                ClientRefb = job.ClientRefb,
                OurRef = job.OurRef,
                Notes = job.Notes,
                TrackingEmail = null,
                TrackingMobile = null,
                ProofOfDeliveryEmail = null,
                ProofOfDeliveryMobile = null,
                JobStatus = job.JobStatus,
                Done = job.Done,
                RemoteJob = job.RemoteJob,
                Qty = job.Qty,
                Amount = summedAmount,
                CourierId = linehaulRun?.CourierId ?? null,
                RegionId = linehaul.ToDepotId,
                LinehaulRunId = linehaulRun?.Id ?? null,
                Barcode = linehaulJobNumber,
                JobRelationshipTypeId = 20,
                DropOffLocationId = linehaul.DropOffLocationId,
                StorageState = schedule.StorageState,
                DeliveryState = schedule.DeliveryState,
                SourceId = 3,
                LoggedInContactId = job.LoggedInContactId,
                ScheduleId = schedule.BulkRunScheduleId,
                ScheduleName = schedule.Name
            });

            var insertedJob = jobs[jobs.IndexOf(job) + 1];
            splitJobs?.Add(insertedJob);

            jobNumberStartCount++;
        }
    }

    /// <summary>
    /// UC #1115 M3. Split weight per leg = what that leg charges for this booking:
    /// run rate else leg (J2), Amount else zone % (D2), fuel, PPD, "Apply client
    /// discount", and the additional item factor for job.Qty when "Discount
    /// additional items" is ticked. Rules live in LinehaulLegPricing, shared with
    /// the schedule builder's price preview. Only the split uses this; the parent
    /// and the linehaul total stay from fncT_BulkZoneRate_WithLinehaul.
    /// Not modelled: the per-item dimension RATE (the same factor on every leg, so
    /// it only shifts weights between legs whose ticks differ).
    /// </summary>
    public List<decimal> GetLinehaulLegWeights(IReadOnlyList<TblBulkScheduleLinehaul> legs, TblBulkJob job, TblBulkRunSchedule? schedule, decimal? zoneBase, decimal mfv)
    {
        // Client may have been soft-deleted between validation and pricing:
        // treat it as zero PPD / zero discount so the batch still lands.
        var client = Context.TucClients.SingleOrDefault(c => c.UcclId == job.ClientId);
        var ppdRate = client?.Ppdrate ?? 0m;
        var ppdDivisor = ppdRate >= 0 ? (1 - ppdRate) : 1;
        int qty = job.Qty ?? 1;
        var addOnPercentage = qty > 1
            ? LinehaulLegPricing.ResolveAddOnPercentage(Context, job.ClientId, job.Speed)
            : 1M;

        return
        [
            .. legs.Select(linehaul =>
            {
                var runRate = LinehaulLegPricing.FindRunRate(Context, linehaul.LinehaulRunId, schedule?.ScheduleId,
                    job.ClientId, job.Speed);
                var figures = LinehaulLegPricing.ResolveFigures(linehaul.Amount, linehaul.AmountPercentage, runRate);
                var raw = LinehaulLegPricing.RawLegPrice(figures, zoneBase ?? 0M) ?? 0M;
                var single = LinehaulLegPricing.SingleItemPrice(raw, mfv, ppdDivisor,
                    LinehaulLegPricing.DiscountDivisor(linehaul.ApplyDiscount, client?.Discount));
                return LinehaulLegPricing.LegTotal(single, qty,
                    LinehaulLegPricing.AdditionalItemFactor(linehaul.ApplyAddOnPercentage, addOnPercentage));
            })
        ];
    }

    /// <summary>UC #1115 M3: the fnc's LinehaulSumAmount split pro rata over the leg weights.</summary>
    public static List<decimal> SplitLinehaulSum(decimal linehaulSumAmount, IReadOnlyList<decimal> weights)
    {
        var total = weights.Sum();
        return
        [
            .. weights.Select(w => total > 0
                ? Math.Round(linehaulSumAmount * (w / total), 2)
                : Math.Round(linehaulSumAmount / weights.Count, 2))
        ];
    }

    /// <summary>
    /// Fuel / MFV factor for the linehaul legs (UTL_fncMFV_FAF_Rates), read once per
    /// booking. Was inside the per-leg GetLinehaulAmount before UC #1115 M3.
    /// </summary>
    protected virtual decimal GetLinehaulMfv(int clientId, DateTime? bookDate, int jobTypeId, int? vehicleSize = null)
    {
        // UTL_fncMFV_FAF_Rates returns a single scalar wrapped in a Rates row.
        // If the function returns no row (missing rate config for this client
        // + speed + date), treat MFV as 0 rather than NRE.
        return Context.Rates
            .FromSqlInterpolated($"SELECT dbo.UTL_fncMFV_FAF_Rates({clientId}, CAST({bookDate ?? DateTime.Now} AS DATE), {jobTypeId}, {vehicleSize}) as rate")
            .FirstOrDefault()?.rate ?? 0m;
    }

    private void InsertPickupJobs(List<TblBulkJob> jobs, TblBulkJob job, ZoneLinehaulRate zoneRates, List<TblBulkJob>? splitJobs, TblBulkRunSchedule schedule, TucClient client)
    {
        var pickupFrom = new PikupAddressDto()
        {
            Company = client.UcclLegalName,
            Address = client.UcclAddress,
            // Same defensive fallback as InsertLinehaulJobs (see above).
            Suburb = Context.TucSuburbs.FirstOrDefault(x => x.UcsuId == client.UcclSuburbId)?.UcsuName
                     ?? client.UcclSuburb?.UcsuName,
            SuburbID = client.UcclSuburbId ?? client.UcclSuburb?.UcsuId ?? 0,
            PostCode = Convert.ToInt32(client.UcclPostCode),
            PickUpLatitude = client.Latitude,
            PickUpLongitude = client.Longitude
        };

        var pickupTo = Context.TblBulkRegions.Where(r => r.BulkRegionId == schedule.PickupDepotId && r.Active == true)
                                .Select(r => new PikupAddressDto()
                                {
                                    Company = r.FromCompany,
                                    Address = r.FromCompany + " " + r.Name + " Depot: " + r.FromAddress,
                                    Suburb = r.FromSuburb,
                                    SuburbID = 0,
                                    PostCode = r.FromPostCode,
                                    PickUpLatitude = r.PickupLatitude,
                                    PickUpLongitude = r.PickupLongitude
                                }).FirstOrDefault();

        if (pickupFrom != null && !string.IsNullOrEmpty(pickupFrom.Suburb))
        {
            pickupFrom.SuburbID = GetSuburbID_FromNameWithPostCode(Context, pickupFrom.Suburb, pickupFrom.PostCode);
        }
        if (pickupTo != null && !string.IsNullOrEmpty(pickupTo.Suburb))
        {
            pickupTo.SuburbID = GetSuburbID_FromNameWithPostCode(Context, pickupTo.Suburb, pickupTo.PostCode);
        }

        if (pickupTo == null)
        {
            return;
        }

        var pickupJobNumber = $"{job.JobNumber}LHP";

        var summedAmount = 0M;
        for (var i = 1; i <= job.Qty; i++)
        {
            var itemAmount = i > 1 ? zoneRates.PickupAddtionItemAmount : zoneRates.PickupBaseAmount;
            summedAmount += itemAmount ?? 0;
        }

        jobs.Insert(jobs.IndexOf(job) + 1, new TblBulkJob()
        {
            JobNumber = pickupJobNumber,
            BookDate = job.BookDate,
            BookTime = CalculatePickupBookingDateTime(job.BookTime, schedule),
            Speed = 142,
            ClientId = job.ClientId,
            ClientCode = job.ClientCode,
            Contact = job.Contact,
            FromCompany = pickupFrom.Company,
            FromAddress = pickupFrom.Address,
            FromSuburb = pickupFrom.Suburb,
            FromPostCode = pickupFrom.PostCode,
            // Same nullable-decimal guard as InsertLinehaulJobs above -
            // depot with unconfigured coords emits null, not "".
            PickUpLatitude = pickupFrom.PickUpLatitude?.ToString(CultureInfo.InvariantCulture),
            PickUpLongitude = pickupFrom.PickUpLongitude?.ToString(CultureInfo.InvariantCulture),
            FromGeoType = job.FromGeoType,
            DeliverToContact = job.DeliverToContact,
            DeliverToPhone = job.DeliverToPhone,
            ToCompany = pickupTo.Company,
            ToAddress = pickupTo.Address,
            ToSuburb = pickupTo.Suburb,
            ToPostCode = pickupTo.PostCode,
            DeliveryLatitude = pickupTo.PickUpLatitude?.ToString(CultureInfo.InvariantCulture),
            DeliveryLongitude = pickupTo.PickUpLongitude?.ToString(CultureInfo.InvariantCulture),
            ToGeoType = job.ToGeoType,
            PickupAddressLine1 = pickupFrom.Company,
            PickupAddressLine2 = pickupFrom.Address,
            PickupAddressLine3 = null,
            PickupAddressLine4 = null,
            PickupAddressLine5 = pickupFrom.Suburb,
            PickupAddressLine6 = null,
            PickupAddressLine7 = pickupFrom.PostCode.ToString(),
            PickupAddressLine8 = null,
            DeliveryAddressLine1 = pickupTo.Company,
            DeliveryAddressLine2 = pickupTo.Address,
            DeliveryAddressLine3 = null,
            DeliveryAddressLine4 = null,
            DeliveryAddressLine5 = pickupTo.Suburb,
            DeliveryAddressLine6 = null,
            DeliveryAddressLine7 = pickupTo.PostCode.ToString(),
            DeliveryAddressLine8 = null,
            Size = job.Size,
            Length = job.Length,
            Width = job.Width,
            Height = job.Height,
            Weight = job.Weight,
            ClientRefa = job.ClientRefa,
            ClientRefb = job.ClientRefb,
            OurRef = job.OurRef,
            Notes = job.Notes,
            TrackingEmail = null,
            TrackingMobile = null,
            TrackingMethod = null,
            ProofOfDeliveryEmail = null,
            ProofOfDeliveryMobile = null,
            JobStatus = job.JobStatus,
            Done = job.Done,
            RemoteJob = job.RemoteJob,
            Qty = job.Qty,
            Amount = summedAmount,
            Multibox = false,
            SourceId = 3,
            LoggedInContactId = job.LoggedInContactId,
            Barcode = pickupJobNumber,
            JobRelationshipTypeId = 20,
            DropOffLocationId = schedule.DropOffLocationId,
            StorageState = schedule.StorageState,
            DeliveryState = schedule.DeliveryState,
            ScheduleId = schedule.BulkRunScheduleId,
            ScheduleName = schedule.Name
        });

        var insertedJob = jobs[jobs.IndexOf(job) + 1];
        splitJobs?.Add(insertedJob);
    }

    private void InsertDeliveryJobs(List<TblBulkJob> jobs, TblBulkJob job, ZoneLinehaulRate zoneRates, List<TblBulkJob>? splitJobs, TblBulkRunSchedule schedule, TucClient client)
    {
        var deliveryJobNumber = $"{job.JobNumber}DEL";

        var summedAmount = 0M;
        for (var i = 1; i <= job.Qty; i++)
        {
            var itemAmount = i > 1 ? zoneRates.ZoneAddtionItemAmount : zoneRates.ZoneAmount;
            summedAmount += itemAmount ?? 0;
        }

        jobs.Insert(jobs.IndexOf(job) + 1, new TblBulkJob()
        {
            JobNumber = deliveryJobNumber,
            BookDate = job.BookDate,
            BookTime = job.BookTime,
            Speed = job.Speed,
            ClientId = job.ClientId,
            ClientCode = job.ClientCode,
            Contact = job.Contact,
            FromCompany = job.FromCompany,
            FromAddress = job.FromAddress,
            FromSuburb = job.FromSuburb,
            FromPostCode = job.FromPostCode,
            // job.PickUpLatitude/Longitude are already string on TblBulkJob.
            // Calling .ToString() on a null string throws NRE - just assign
            // the raw value so unresolved coords propagate as null and don't
            // blow up the whole batch.
            PickUpLatitude = job.PickUpLatitude,
            PickUpLongitude = job.PickUpLongitude,
            FromGeoType = job.FromGeoType,
            DeliverToContact = job.DeliverToContact,
            DeliverToPhone = job.DeliverToPhone,
            ToCompany = job.ToCompany,
            ToAddress = job.ToAddress,
            ToSuburb = job.ToSuburb,
            ToPostCode = job.ToPostCode,
            // Same guard as PickUp above: raw string, no .ToString().
            DeliveryLatitude = job.DeliveryLatitude,
            DeliveryLongitude = job.DeliveryLongitude,
            ToGeoType = job.ToGeoType,
            PickupAddressLine1 = job.PickupAddressLine1,
            PickupAddressLine2 = job.PickupAddressLine2,
            PickupAddressLine3 = job.PickupAddressLine3,
            PickupAddressLine4 = job.PickupAddressLine4,
            PickupAddressLine5 = job.PickupAddressLine5,
            PickupAddressLine6 = job.PickupAddressLine6,
            PickupAddressLine7 = job.PickupAddressLine7,
            PickupAddressLine8 = job.PickupAddressLine8,
            DeliveryAddressLine1 = job.DeliveryAddressLine1,
            DeliveryAddressLine2 = job.DeliveryAddressLine2,
            DeliveryAddressLine3 = job.DeliveryAddressLine3,
            DeliveryAddressLine4 = job.DeliveryAddressLine4,
            DeliveryAddressLine5 = job.DeliveryAddressLine5,
            DeliveryAddressLine6 = job.DeliveryAddressLine6,
            DeliveryAddressLine7 = job.DeliveryAddressLine7,
            DeliveryAddressLine8 = job.DeliveryAddressLine8,
            Size = job.Size,
            Length = job.Length,
            Width = job.Width,
            Height = job.Height,
            Weight = job.Weight,
            ClientRefa = job.ClientRefa,
            ClientRefb = job.ClientRefb,
            OurRef = job.OurRef,
            Notes = job.Notes,
            TrackingEmail = string.IsNullOrWhiteSpace(job.TrackingEmail) ? null : job.TrackingEmail.Trim(),
            TrackingMobile = string.IsNullOrWhiteSpace(job.TrackingMobile) ? null : job.TrackingMobile.Trim(),
            TrackingMethod = job.TrackingMethod,
            ProofOfDeliveryEmail = string.IsNullOrWhiteSpace(job.TrackingEmail) ? null : job.TrackingEmail.Trim(),
            ProofOfDeliveryMobile = string.IsNullOrWhiteSpace(job.TrackingMobile) ? null : job.TrackingMobile.Trim(),
            JobStatus = job.JobStatus,
            Done = job.Done,
            RemoteJob = job.RemoteJob,
            Qty = job.Qty,
            Amount = summedAmount,
            Multibox = job.Qty > 1,
            SourceId = 3,
            LoggedInContactId = job.LoggedInContactId,
            Barcode = deliveryJobNumber,
            JobRelationshipTypeId = 20,
            DropOffLocationId = schedule.DropOffLocationId,
            StorageState = schedule.StorageState,
            DeliveryState = schedule.DeliveryState,
            ScheduleId = schedule.BulkRunScheduleId,
            ScheduleName = schedule.Name
        });

        var insertedJob = jobs[jobs.IndexOf(job) + 1];
        splitJobs?.Add(insertedJob);
    }

    // ---- lookups ----------------------------------------------------------

    public static int GetSuburbID_FromNameWithPostCode(DynamicDespatchDbContext context, string suburbName, int? postcode)
    {
        // UTL_fncSuburb_FromNameWithPostCode returns 0 when nothing matches,
        // but the wrapping SqlInterpolated + FromSqlInterpolated projection
        // is technically nullable at the row level. Guard both paths.
        var row = context.SuburbID
            .FromSqlInterpolated($"select dbo.UTL_fncSuburb_FromNameWithPostCode({suburbName}, NULL, {postcode}) as SuburbID")
            .FirstOrDefault();
        return row?.SuburbID ?? 0;
    }

    public DateTime CalculateLinehaulBookingDateTime(DateTime scheduleDateTime, int? linehaulDepartureAdvanceDays, string linehaulWeekday)
    {
        var linehaulBookingDateTime = scheduleDateTime.AddDays(-linehaulDepartureAdvanceDays ?? 0);

        if (!string.IsNullOrEmpty(linehaulWeekday))
        {
            var adjustedLinehaulWeekday = linehaulWeekday.Length == 7 ? linehaulWeekday : "000000";

            var currentDayOfWeek = linehaulBookingDateTime.DayOfWeek;

            var currentIndex = ((int)currentDayOfWeek + 6) % 7;
            var currentWeekdayChar = adjustedLinehaulWeekday[currentIndex];

            if (currentWeekdayChar != '1')
            {
                for (var i = 1; i <= 7; i++)
                {
                    var forwardIndex = ((int)currentDayOfWeek + 6 + i) % 7;
                    var backwardIndex = ((int)currentDayOfWeek + 6 - i + 7) % 7;

                    var forwardWeekdayChar = adjustedLinehaulWeekday[forwardIndex];
                    var backwardWeekdayChar = adjustedLinehaulWeekday[backwardIndex];

                    if (forwardWeekdayChar == '1')
                    {
                        linehaulBookingDateTime = linehaulBookingDateTime.AddDays(i);
                        break;
                    }
                    else if (backwardWeekdayChar == '1')
                    {
                        linehaulBookingDateTime = linehaulBookingDateTime.AddDays(-i);
                        break;
                    }
                }
            }
        }

        linehaulBookingDateTime = linehaulBookingDateTime > DateTime.Now ? linehaulBookingDateTime : DateTime.Now;

        linehaulBookingDateTime = linehaulBookingDateTime < scheduleDateTime ? linehaulBookingDateTime : scheduleDateTime;

        return linehaulBookingDateTime;
    }

    public int? GetStockSizeId(decimal? length, decimal? width, decimal? height, decimal? weight)
    {
        return Context.TblGssstockSizes.FirstOrDefault(x => x.Width == (double)width && x.Length == (double)length && x.Height == (double)height && x.IsDefaultSize == true && x.ClientId == null)?.Id;
    }

    private static DateTime CalculatePickupBookingDateTime(DateTime bookTime, TblBulkRunSchedule schedule)
    {
        if (schedule.ApplyPickupCutoff.HasValue && schedule.ApplyPickupCutoff.Value && schedule.PickupCutoff is > 0)
        {
            bookTime = bookTime.AddMinutes(-(double)schedule.PickupCutoff.Value);
        }

        return bookTime;
    }

    // ---- zone / zip lookups ----------------------------------------------

    private async Task<ZoneLocationDto> GetLocationForZip(string zipCode, int? clientId = null)
    {
        if (IsUsTenant())
        {
            return await Context.ZoneZips
                .Include(z => z.ZoneName.Location)
                .Where(z => z.Zip.ToString() == zipCode &&
                           (clientId == null || z.ClientId == clientId || z.ClientId == null) &&
                           z.ZoneName.LocationId.HasValue)
                .OrderByDescending(z => z.ClientId)
                .Select(z => new ZoneLocationDto
                {
                    ZoneZipId = z.ZoneZipId,
                    LocationId = z.ZoneName.LocationId,
                    FromCompany = z.ZoneName.Location.FromCompany,
                    FromAddress = z.ZoneName.Location.FromAddress,
                    AddressLine5 = z.ZoneName.Location.AddressLine5,
                    AddressLine6 = z.ZoneName.Location.AddressLine6,
                    AddressLine7 = z.ZoneName.Location.AddressLine7,
                    PickupLatitude = z.ZoneName.Location.PickupLatitude,
                    PickupLongitude = z.ZoneName.Location.PickupLongitude
                })
                .FirstOrDefaultAsync();
        }
        else
        {
            if (!int.TryParse(zipCode, out var postCode))
            {
                return null;
            }

            return await Context.BulkZonePostcodes
                .Include(bzp => bzp.Depot)
                .Where(bzp => bzp.PostCode == postCode &&
                             bzp.DepotId.HasValue &&
                             bzp.Depot != null &&
                             bzp.Depot.Active == true)
                .Select(bzp => new ZoneLocationDto
                {
                    ZoneZipId = bzp.Id,
                    LocationId = bzp.DepotId,
                    FromCompany = bzp.Depot.FromCompany,
                    FromAddress = bzp.Depot.FromAddress,
                    AddressLine5 = bzp.Depot.FromSuburb,
                    AddressLine6 = null,
                    AddressLine7 = bzp.Depot.FromPostCode.ToString(),
                    PickupLatitude = bzp.Depot.PickupLatitude,
                    PickupLongitude = bzp.Depot.PickupLongitude
                })
                .FirstOrDefaultAsync();
        }
    }

    private async Task<int?> GetLocationIdFromZipCode(List<ZipCodeDto> zipCodes, string postCode)
    {
        var zipCode = zipCodes.FirstOrDefault(x =>
            AddressUtility.FormatPostCode(x.Zip) == AddressUtility.FormatPostCode(postCode));

        if (zipCode == null)
        {
            return null;
        }

        if (IsUsTenant())
        {
            var zoneZip = await Context.ZoneZips
                .Include(z => z.ZoneName)
                .FirstOrDefaultAsync(z => z.ZoneZipId == zipCode.Id);

            return zoneZip?.ZoneName?.LocationId;
        }
        else
        {
            var bulkZone = await Context.BulkZonePostcodes
                .FirstOrDefaultAsync(x => x.Id == zipCode.Id);

            return bulkZone?.DepotId;
        }
    }

    private async Task<string> GetFromLatLngFromZipCode(List<ZipCodeDto> zipCodes, string postCode)
    {
        var zipCode = zipCodes.FirstOrDefault(x =>
            AddressUtility.FormatPostCode(x.Zip) == AddressUtility.FormatPostCode(postCode));

        if (zipCode == null)
        {
            return null;
        }

        if (IsUsTenant())
        {
            var zoneZip = await Context.ZoneZips
                .Include(z => z.ZoneName.Location)
                .FirstOrDefaultAsync(z => z.ZoneZipId == zipCode.Id);

            return zoneZip?.ZoneName?.Location is { PickupLatitude: not null, PickupLongitude: not null }
                ? $"{zoneZip.ZoneName.Location.PickupLatitude},{zoneZip.ZoneName.Location.PickupLongitude}"
                : null;
        }
        else
        {
            var bulkZone = await Context.BulkZonePostcodes
                .FirstOrDefaultAsync(x => x.Id == zipCode.Id);

            return bulkZone?.FromLatLng;
        }
    }

    private async Task<Dictionary<string, string>> GetStateMapping(List<TblBulkJob> jobs)
    {
        var stateMapping = new Dictionary<string, string>();

        if (!IsUsTenant())
        {
            return stateMapping;
        }

        var allZipCodes = jobs.SelectMany(j => new[] { j.FromPostCode?.ToString(), j.ToPostCode?.ToString() })
            .Where(z => !string.IsNullOrEmpty(z))
            .Distinct()
            .ToList();

        var stateData = await Context.ZoneZips
            .Include(z => z.ZoneName.Location)
            .Where(z => allZipCodes.Contains(z.Zip) && z.ZoneName.LocationId.HasValue)
            .Select(z => new { ZipCode = z.Zip.ToString(), State = z.ZoneName.Location.AddressLine6 })
            .ToListAsync();

        foreach (var item in stateData.Where(item => !stateMapping.ContainsKey(item.ZipCode)))
        {
            stateMapping[item.ZipCode] = item.State;
        }

        return stateMapping;
    }
}
