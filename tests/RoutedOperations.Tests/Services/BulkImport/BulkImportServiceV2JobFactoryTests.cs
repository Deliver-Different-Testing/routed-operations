using RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;
using RoutedOperations.Core.Application.Services.BulkImport;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.BulkImport;

// Covers the Import dispatcher and its two-branch ProcessOnDemand /
// ProcessRoutedJobs flows. Both flows call SPs at their happy-path exit
// (INT_stpJob_BulkInsertAsync / DD_stpJob_InsertExceleratorAsync /
// UTL_fncSuburb_FromNameWithPostCode etc.), which the InMemory provider
// does not implement, so the tests here exercise the pre-SP guard clauses
// where the entire behaviour is validation logic that runs before any DB
// procedure call fires.
public class BulkImportServiceV2JobFactoryTests
{
    // ---------------- Import (top-level dispatch) -----------------

    [Fact]
    public async Task Import_UnknownClient_ReturnsInvalidClientMessage()
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out _, out _, countryCode: "US");
        var req = new BulkImportRequest
        {
            ClientId = 999,
            SpeedId = 1,
            BookDate = DateTime.Today.AddDays(1),
            JobType = "ondemand",
            Jobs = new List<BulkImportJobCreateDto> { new() { JobNumber = "J1", ToAddress = "T", ToContact = "C" } }
        };
        var resp = await svc.Import(contactId: 1, req);

        Assert.False(resp.Success);
        Assert.Contains(resp.Messages, m => m.Message == "Invalid client.");
    }

    [Fact]
    public async Task Import_OnDemand_BookDateInPast_ReturnsFutureMessage()
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out var seed, out _, countryCode: "US", clientTypeId: "4", timeZone: "UTC");
        SeedMinimalClient(seed, 5, speedId: 1);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var req = new BulkImportRequest
        {
            ClientId = 5,
            SpeedId = 1,
            BookDate = DateTime.UtcNow.AddDays(-5),
            JobType = "ondemand",
            Jobs = new List<BulkImportJobCreateDto> { new() { JobNumber = "J1", ToAddress = "T", ToContact = "C" } }
        };
        var resp = await svc.Import(contactId: 1, req);

        Assert.False(resp.Success);
        Assert.Contains(resp.Messages, m => m.Message == "Book date must be in the future.");
    }

    [Fact]
    public async Task Import_OnDemand_MismatchedSpeed_ReturnsInvalidSpeed()
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out var seed, out _, countryCode: "US", clientTypeId: "4", timeZone: "UTC");
        SeedMinimalClient(seed, 5, speedId: 42);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var req = new BulkImportRequest
        {
            ClientId = 5,
            SpeedId = 999, // doesn't match client's speed
            BookDate = DateTime.UtcNow.AddDays(10),
            JobType = "ondemand",
            Jobs = new List<BulkImportJobCreateDto> { new() { JobNumber = "J1", ToAddress = "T", ToContact = "C" } }
        };
        var resp = await svc.Import(contactId: 1, req);

        Assert.False(resp.Success);
        Assert.Contains(resp.Messages, m => m.Message == "Invalid speed.");
    }

    [Fact]
    public async Task Import_OnDemand_EmptyJobs_ReturnsNoJobsMessage()
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out var seed, out _, countryCode: "US", clientTypeId: "4", timeZone: "UTC");
        SeedMinimalClient(seed, 5, speedId: 1);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var req = new BulkImportRequest
        {
            ClientId = 5,
            SpeedId = 1,
            BookDate = DateTime.UtcNow.AddDays(10),
            JobType = "ondemand",
            Jobs = new List<BulkImportJobCreateDto>()
        };
        var resp = await svc.Import(contactId: 1, req);

        Assert.False(resp.Success);
        Assert.Contains(resp.Messages, m => m.Message == "No jobs to import.");
    }

    [Fact]
    public async Task Import_OnDemand_SpeedIdZero_ClientSpeedNotLoaded_ReturnsInvalidSpeed()
    {
        // The client anonymous type projection loads Speed by
        // Context.TucJobTypes.Where(s => s.UcjtId == request.SpeedId), so a
        // request with SpeedId=0 finds no default speed row, the coercion
        // condition (client.Speed?.UcjtId is int) is false, and the
        // downstream validator fires "Invalid speed." Locking this in as
        // current behaviour so a future fix to fall back on client.DefaultSpeed
        // flips this test cleanly.
        var svc = BulkImportServiceV2CoreTests.NewSvc(out var seed, out _, countryCode: "US", clientTypeId: "4", timeZone: "UTC");
        SeedMinimalClient(seed, 5, speedId: 7);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var req = new BulkImportRequest
        {
            ClientId = 5,
            SpeedId = 0,
            BookDate = DateTime.UtcNow.AddDays(10),
            JobType = "ondemand",
            Jobs = new List<BulkImportJobCreateDto> { new() { JobNumber = "J1", ToAddress = "T", ToContact = "C" } }
        };
        var resp = await svc.Import(contactId: 1, req);
        Assert.False(resp.Success);
        Assert.Contains(resp.Messages, m => m.Message == "Invalid speed.");
    }

    // ---------------- Routed branch -----------------

    [Fact]
    public async Task Import_Routed_UnknownClient_ReturnsInvalidClient()
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out _, out _, countryCode: "US");
        var req = new BulkImportRequest
        {
            ClientId = 999,
            SpeedId = 1,
            BookDate = DateTime.UtcNow.AddDays(10),
            JobType = "routed",
            Jobs = new List<BulkImportJobCreateDto> { new() { JobNumber = "J1", ToAddress = "T", ToContact = "C" } }
        };
        var resp = await svc.Import(contactId: 1, req);

        Assert.False(resp.Success);
        Assert.Contains(resp.Messages, m => m.Message == "Invalid client.");
    }

    [Fact]
    public async Task Import_Routed_InvalidOriginLocationId_ReturnsError()
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out var seed, out _, countryCode: "US", clientTypeId: "4", timeZone: "UTC");
        SeedMinimalClient(seed, 5, speedId: 1);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var req = new BulkImportRequest
        {
            ClientId = 5,
            SpeedId = 1,
            BookDate = DateTime.UtcNow.AddDays(10),
            JobType = "routed",
            OriginLocationId = 42, // not present
            Jobs = new List<BulkImportJobCreateDto> { new() { JobNumber = "J1", ToAddress = "T", ToContact = "C" } }
        };
        var resp = await svc.Import(contactId: 1, req);

        Assert.False(resp.Success);
        Assert.Contains(resp.Messages, m => m.Message == "Selected Origin Location does not exist or is not active.");
    }

    [Fact]
    public async Task Import_Routed_MismatchedSpeed_ReturnsInvalidSpeed()
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out var seed, out _, countryCode: "US", clientTypeId: "4", timeZone: "UTC");
        SeedMinimalClient(seed, 5, speedId: 42);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var req = new BulkImportRequest
        {
            ClientId = 5,
            SpeedId = 999,
            BookDate = DateTime.UtcNow.AddDays(10),
            JobType = "routed",
            Jobs = new List<BulkImportJobCreateDto> { new() { JobNumber = "J1", ToAddress = "T", ToContact = "C" } }
        };
        var resp = await svc.Import(contactId: 1, req);

        Assert.False(resp.Success);
        Assert.Contains(resp.Messages, m => m.Message == "Invalid speed.");
    }

    [Fact]
    public async Task Import_Routed_ScheduleIdSet_ButInvalid_ReturnsInvalidSchedule()
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out var seed, out _, countryCode: "US", clientTypeId: "4", timeZone: "UTC");
        SeedMinimalClient(seed, 5, speedId: 1);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var req = new BulkImportRequest
        {
            ClientId = 5,
            SpeedId = 1,
            ScheduleId = 12345,
            BookDate = DateTime.UtcNow.AddDays(10),
            JobType = "routed",
            Jobs = new List<BulkImportJobCreateDto> { new() { JobNumber = "J1", ToAddress = "T", ToContact = "C" } }
        };
        var resp = await svc.Import(contactId: 1, req);

        Assert.False(resp.Success);
        Assert.Contains(resp.Messages, m => m.Message == "Invalid schedule.");
    }

    [Fact]
    public async Task Import_Routed_UsTenant_NoOriginResolution_ReturnsErrorMessage()
    {
        // US tenant, no schedule region + no RouteFromClientSite + no
        // OriginLocationId -> Steve's 4-step precedence exhausts.
        var svc = BulkImportServiceV2CoreTests.NewSvc(out var seed, out _, countryCode: "US", clientTypeId: "4", timeZone: "UTC");
        SeedMinimalClient(seed, 5, speedId: 1);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var req = new BulkImportRequest
        {
            ClientId = 5,
            SpeedId = 1,
            BookDate = DateTime.UtcNow.AddDays(10),
            JobType = "routed",
            Jobs = new List<BulkImportJobCreateDto>
            {
                new() { JobNumber = "J1", ToAddress = "T", ToContact = "C" }
            }
        };
        var resp = await svc.Import(contactId: 1, req);

        Assert.False(resp.Success);
        Assert.Contains(resp.Messages, m => m.Message?.StartsWith("Could not resolve a rating origin") == true);
    }

    [Fact]
    public async Task Import_NullJobType_TreatsAsRouted()
    {
        // Blank JobType hits the else-branch (routed). Unknown client -> "Invalid client."
        var svc = BulkImportServiceV2CoreTests.NewSvc(out _, out _, countryCode: "US");
        var req = new BulkImportRequest
        {
            ClientId = 999,
            SpeedId = 1,
            BookDate = DateTime.UtcNow.AddDays(10),
            JobType = null,
            Jobs = new List<BulkImportJobCreateDto> { new() { JobNumber = "J1", ToAddress = "T", ToContact = "C" } }
        };
        var resp = await svc.Import(contactId: 1, req);
        Assert.False(resp.Success);
    }

    [Fact]
    public async Task Import_UtcBookDate_ConvertedToTenantTime()
    {
        // The conversion should not throw when TimeZone claim is UTC.
        var svc = BulkImportServiceV2CoreTests.NewSvc(out _, out _, countryCode: "US", timeZone: "UTC");
        var req = new BulkImportRequest
        {
            ClientId = 999,
            SpeedId = 1,
            BookDate = DateTime.SpecifyKind(DateTime.UtcNow.AddDays(10), DateTimeKind.Utc),
            JobType = "ondemand",
            Jobs = new List<BulkImportJobCreateDto> { new() { JobNumber = "J1", ToAddress = "T", ToContact = "C" } }
        };
        var resp = await svc.Import(contactId: 1, req);
        Assert.False(resp.Success); // client not found - but no throw
    }

    [Fact]
    public async Task Import_CourierPercentageOverride_RoundedToFourDp()
    {
        // Staff only: a customer's override is dropped (BulkImportCustomerScopeTests).
        var svc = BulkImportServiceV2CoreTests.NewSvc(out _, out _, countryCode: "US", clientTypeId: "4");
        var req = new BulkImportRequest
        {
            ClientId = 999,
            SpeedId = 1,
            BookDate = DateTime.UtcNow.AddDays(10),
            JobType = "ondemand",
            Jobs = new List<BulkImportJobCreateDto>
            {
                new() { JobNumber = "J1", ToAddress = "T", ToContact = "C", CourierPercentageOverride = 0.123456789m }
            }
        };
        // The mutation happens in-place before the client lookup.
        await svc.Import(contactId: 1, req);
        Assert.Equal(0.1235m, req.Jobs!.First().CourierPercentageOverride);
    }

    // Seed the minimum for the `client` anonymous type projection in Import
    // to return a non-null row. Contact link required for non-internal, but
    // clientTypeId="4" (tenant staff) bypasses that.
    // "Invalid suburb(s)." on its own gave the operator nothing to look for in
    // a file of hundreds of rows. The message now names each row the server
    // could not place and the suburb and postcode it was given, so the row can
    // be found and fixed. The client-site origin carries no pickup suburb on
    // NZ, so the pickup side is reported too.
    [Fact]
    public async Task Import_Routed_Nz_UnknownSuburb_NamesTheRowAndTheValue()
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out var seed, out _, countryCode: "NZ", clientTypeId: "4", timeZone: "UTC");
        SeedMinimalClient(seed, 5, speedId: 1);
        seed.TucSuburbs.Add(new TucSuburb { UcsuId = 1, UcsuName = "Ponsonby", PostCode = "1011" });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var req = new BulkImportRequest
        {
            ClientId = 5,
            SpeedId = 1,
            BookDate = DateTime.UtcNow.AddDays(10),
            JobType = "routed",
            RouteFromClientSite = true,
            Jobs = new List<BulkImportJobCreateDto>
            {
                new() { JobNumber = "J1", FromAddress = "1 Pick St", ToAddress = "T", ToContact = "C", ToSuburb = "Ponsonby", ToPostCode = "1011" },
                new() { JobNumber = "J2", FromAddress = "1 Pick St", ToAddress = "T", ToContact = "C", ToSuburb = "Nowhereville", ToPostCode = "614" }
            }
        };
        var resp = await svc.Import(contactId: 1, req);

        Assert.False(resp.Success);
        var msg = Assert.Single(resp.Messages).Message;
        Assert.StartsWith("Invalid suburb(s)", msg);
        Assert.Contains("row 2", msg);
        Assert.Contains("'Nowhereville'", msg);
        Assert.Contains("614", msg);
        // Row 1's delivery suburb resolved, so it is reported for pickup only.
        Assert.DoesNotContain("'Ponsonby'", msg);
    }

    // #316/#319 server side. A blank name / address / job number cell hit a
    // bare .Trim() in the job build and threw, so the operator saw
    // "Import failed: <stack>". Each blank cell must come back as one line
    // naming the row (1-based within this request) and the column, with the
    // labels the Map Columns step shows for the tenant.
    [Theory]
    [InlineData("NZ", "To Contact", "To Address")]
    [InlineData("US", "Contact", "Address")]
    public async Task Import_Routed_BlankRequiredCells_NameTheRowAndColumn(string country, string contactLabel, string addressLabel)
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out var seed, out _, countryCode: country, clientTypeId: "4", timeZone: "UTC");
        SeedMinimalClient(seed, 5, speedId: 1);
        seed.TucSuburbs.Add(new TucSuburb { UcsuId = 1, UcsuName = "Ponsonby", PostCode = "1011" });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var req = new BulkImportRequest
        {
            ClientId = 5,
            SpeedId = 1,
            BookDate = DateTime.UtcNow.AddDays(10),
            JobType = "routed",
            RouteFromClientSite = true,
            Jobs = new List<BulkImportJobCreateDto>
            {
                new() { JobNumber = "J1", FromAddress = "1 Pick St", ToAddress = "T", ToContact = "C", ToSuburb = "Ponsonby", ToPostCode = "1011" },
                new() { JobNumber = "J2", FromAddress = "1 Pick St", ToAddress = "T", ToContact = null, ToSuburb = "Ponsonby", ToPostCode = "1011" },
                new() { JobNumber = "J3", FromAddress = "1 Pick St", ToAddress = "  ", ToContact = "C", ToSuburb = "Ponsonby", ToPostCode = "1011" },
                new() { JobNumber = null, FromAddress = "1 Pick St", ToAddress = "T", ToContact = "C", ToSuburb = "Ponsonby", ToPostCode = "1011" }
            }
        };
        var resp = await svc.Import(contactId: 1, req);

        Assert.False(resp.Success);
        Assert.Equal(new[]
        {
            $"Row 2: {contactLabel} is blank",
            $"Row 3: {addressLabel} is blank",
            "Row 4: Job Number is blank"
        }, resp.Messages.Select(m => m.Message).ToArray());
    }

    // #332 server half: the on-demand / truck pickup geocode overwrote a
    // filled-in sheet postcode with HERE's suggestion. There is no accept
    // step for the pickup, so the sheet value must win and the geocoder may
    // only fill a blank cell.
    [Theory]
    [InlineData("0614", "1062", "0614", "0614")]   // sheet filled: kept
    [InlineData("02110", "02139", "02110", "02110")] // US zip: kept
    [InlineData("", "1062", "0614", "1062")]       // blank: suggestion fills it
    [InlineData(null, null, "0614", "0614")]       // blank, no suggestion: geocoded echo
    public void OriginPostCodeAfterGeocode_SheetValueWins(string sheet, string suggested, string geocoded, string expected)
    {
        Assert.Equal(expected, BulkImportServiceV2.OriginPostCodeAfterGeocode(sheet, suggested, geocoded));
    }

    // ---------------- Schedule must be bookable (bulk-import-schedule-client-links) -----------------

    // Hub Group's schedule (linked to 84 only, not a default), as Cheetah's
    // will be once Steve sets them to Specific clients.
    private static void SeedHubGroupSchedule(DynamicDespatchDbContext seed, DateTime bookDate, string originType = "depot", TimeSpan? startTime = null)
    {
        var dow = bookDate.DayOfWeek == DayOfWeek.Sunday ? (short)7 : (short)bookDate.DayOfWeek;
        seed.TblBulkRegions.Add(new TblBulkRegion { BulkRegionId = 3, Name = "KC", FromCompany = "Depot", FromAddress = "1 Depot Rd", FromSuburb = "KC", FromPostCode = 64101, Active = true });
        seed.BulkRunScheduleHeaders.Add(new BulkRunScheduleHeader { ScheduleId = 30, Name = "Hub Group Residential", IsActive = true, OriginType = originType, OriginRegionId = originType == "client" ? 3 : null });
        seed.TblBulkRunSchedules.Add(new TblBulkRunSchedule { BulkRunScheduleId = 300, ScheduleId = 30, Name = "Hub Group Residential", Region = 3, SpeedId = 1, DayOfWeek = dow, StartTime = startTime ?? new TimeSpan(9, 0, 0), CutoffHours = 0 });
        seed.ScheduleClients.Add(new ScheduleClient { ScheduleId = 30, ClientId = 84, CreatedUtc = DateTime.UtcNow, CreatedBy = "test" });
    }

    private static BulkImportRequest RoutedFor(int clientId, DateTime bookDate, int? scheduleId) => new()
    {
        ClientId = clientId,
        SpeedId = 1,
        ScheduleId = scheduleId,
        BookDate = bookDate,
        JobType = "routed",
        Jobs = new List<BulkImportJobCreateDto> { new() { JobNumber = "J1", ToAddress = "T", ToContact = "C" } }
    };

    // The Cheetah bug at the submit check: a stale tab or an API call that
    // sends Hub Group's schedule for EFW is refused. Before, any ClientId
    // NULL day row passed.
    [Fact]
    public async Task Import_Routed_AnotherClientsLinkedSchedule_ReturnsInvalidSchedule()
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out var seed, out _, countryCode: "US", clientTypeId: "4", timeZone: "UTC");
        SeedMinimalClient(seed, 86, speedId: 1);
        var bookDate = DateTime.UtcNow.Date.AddDays(10);
        SeedHubGroupSchedule(seed, bookDate);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var resp = await svc.Import(contactId: 1, RoutedFor(86, bookDate, scheduleId: 300));

        Assert.False(resp.Success);
        Assert.Contains(resp.Messages, m => m.Message == "Invalid schedule.");
    }

    // Control: the linked client gets past the schedule check with the same
    // schedule (it fails later on rating origin, which is not the point).
    [Fact]
    public async Task Import_Routed_OwnLinkedSchedule_PassesTheScheduleCheck()
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out var seed, out _, countryCode: "US", clientTypeId: "4", timeZone: "UTC");
        SeedMinimalClient(seed, 84, speedId: 1);
        var bookDate = DateTime.UtcNow.Date.AddDays(10);
        SeedHubGroupSchedule(seed, bookDate);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var resp = await svc.Import(contactId: 1, RoutedFor(84, bookDate, scheduleId: 300));

        Assert.DoesNotContain(resp.Messages, m => m.Message == "Invalid schedule.");
    }

    // Auto-select (no ScheduleId sent) picks only a schedule the client can
    // book, and runs before the OriginType read: Hub Group's client-origin
    // schedule is auto-picked and its "no geocoded site" guard fires.
    [Fact]
    public async Task Import_Routed_AutoSelect_PicksOwnSchedule_AndAppliesItsOrigin()
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out var seed, out _, countryCode: "US", clientTypeId: "4", timeZone: "UTC");
        SeedMinimalClient(seed, 84, speedId: 1);
        var bookDate = DateTime.UtcNow.Date.AddDays(10);
        SeedHubGroupSchedule(seed, bookDate, originType: "client");
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var resp = await svc.Import(contactId: 1, RoutedFor(84, bookDate, scheduleId: null));

        Assert.False(resp.Success);
        Assert.Contains(resp.Messages, m => m.Message?.Contains("has no geocoded site address") == true);
    }

    // Same data, EFW: Hub Group's schedule is not auto-picked, so its
    // client-origin guard does not fire.
    [Fact]
    public async Task Import_Routed_AutoSelect_DoesNotPickAnotherClientsSchedule()
    {
        // Hub Group's schedule runs today and its cutoff (today 00:00,
        // tenant time UTC) has passed. Before the fix EFW's auto-select
        // picked it (its day row has ClientId NULL) and the import died on
        // "Schedule cutoff exceeded."; now nothing is picked, so the cutoff
        // check never runs for EFW.
        var svc = BulkImportServiceV2CoreTests.NewSvc(out var seed, out _, countryCode: "US", clientTypeId: "4", timeZone: "UTC");
        SeedMinimalClient(seed, 86, speedId: 1);
        var bookDate = DateTime.UtcNow.Date;
        SeedHubGroupSchedule(seed, bookDate, startTime: TimeSpan.Zero);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var request = RoutedFor(86, bookDate, scheduleId: null);
        var resp = await svc.Import(contactId: 1, request);

        Assert.Null(request.ScheduleId);
        Assert.DoesNotContain(resp.Messages, m => m.Message == "Schedule cutoff exceeded.");
        Assert.DoesNotContain(resp.Messages, m => m.Message == "Invalid schedule.");
    }

    internal static void SeedMinimalClient(DynamicDespatchDbContext seed, int clientId, int speedId)
    {
        seed.TucClients.Add(new TucClient
        {
            UcclId = clientId,
            UcclCode = "C",
            UcclName = "N",
            UcclActive = true,
            JobPrefix = "P"
        });
        seed.TucJobTypes.Add(new TucJobType { UcjtId = speedId, UcjtName = "Speed", SystemName = "Sys", ZoneRated = false });
    }
}
