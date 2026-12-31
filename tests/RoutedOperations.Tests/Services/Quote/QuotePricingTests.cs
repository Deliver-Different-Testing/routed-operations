using RoutedOperations.Core.Application.Dtos.Quote;
using RoutedOperations.Core.Application.Services.BulkImport;
using RoutedOperations.Core.Application.Services.Quote;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Infrastructure;

namespace RoutedOperations.Tests.Services.Quote;

// Joins the NwShip collection: pricing reads WebAPIUrl, which the Route Viewer
// booking tests null on purpose, and env vars are process-global.
[Collection(RouteViewer.NwShipEnvironment.CollectionName)]
public class QuotePricingTests
{
    private static readonly DateTime RateAt = new(2026, 12, 7, 9, 0, 0);

    // StartAsync refuses to queue unless every pricing setting is present, so
    // every test starts from a fully configured server.
    public QuotePricingTests()
    {
        SetTokenEnv();
        Environment.SetEnvironmentVariable("WebAPIUrl", "https://api.example.test/api");
    }

    private static TblQuoteJob AuJob(int id = 1, string toPostCode = "0800") => new()
    {
        QuoteJobId = id,
        QuoteSetCode = "S",
        FromAddress = "1 George St",
        FromSuburb = "Sydney",
        FromPostCode = "2000",
        ToAddress = "5 Smith St",
        ToSuburb = "Darwin",
        ToPostCode = toPostCode,
        Items = 2,
        WeightKg = 3.5m,
        Reference = "PO-1"
    };

    // ── Request builder ──────────────────────────────────────────────────

    [Fact]
    public void Builder_AuJob_KeepsLeadingZeroPostcodeAndUsesSuburbAsCity()
    {
        var p = QuoteRatesRequestBuilder.Build(AuJob(), "au", 7, RateAt, out var error);

        Assert.Null(error);
        Assert.NotNull(p);
        Assert.Equal("0800", p!.To.PostCode);
        Assert.Null(p.To.ZipCode);
        Assert.Equal("Darwin", p.To.City);
        Assert.Equal("AU", p.To.CountryCode);
        Assert.Equal(7, p.VehicleSizeId);
        Assert.Equal("2026-12-07T09:00:00", p.DateTime);
        Assert.Equal("PO-1", p.ClientReferenceA);
        var pkg = Assert.Single(p.Packages);
        Assert.Equal(2, pkg.Units);
        Assert.Equal(3.5, pkg.Kg);
    }

    [Fact]
    public void Builder_UsJob_UsesZipCodeAndNeedsState()
    {
        var job = new TblQuoteJob
        {
            FromAddress = "1 A St", FromPostCode = "10011", FromState = "NY", FromSuburb = "New York",
            ToAddress = "2 B St", ToPostCode = "11222", ToState = "NY", ToSuburb = "Brooklyn"
        };

        var p = QuoteRatesRequestBuilder.Build(job, "US", null, RateAt, out var error);

        Assert.Null(error);
        Assert.Equal("11222", p!.To.ZipCode);
        Assert.Null(p.To.PostCode);

        job.ToState = null;
        Assert.Null(QuoteRatesRequestBuilder.Build(job, "US", null, RateAt, out error));
        Assert.Equal("To state is missing", error);

        job.ToState = "NY";
        job.ToSuburb = null;
        Assert.Null(QuoteRatesRequestBuilder.Build(job, "US", null, RateAt, out error));
        Assert.Equal("To city is missing", error);
    }

    [Theory]
    [InlineData(nameof(TblQuoteJob.ToSuburb), "To suburb is missing")]
    [InlineData(nameof(TblQuoteJob.ToPostCode), "To postcode is missing")]
    [InlineData(nameof(TblQuoteJob.ToAddress), "To address is missing")]
    [InlineData(nameof(TblQuoteJob.FromAddress), "From address is missing")]
    public void Builder_MissingField_ReturnsReadableError(string field, string expected)
    {
        var job = AuJob();
        typeof(TblQuoteJob).GetProperty(field)!.SetValue(job, null);

        var p = QuoteRatesRequestBuilder.Build(job, "AU", null, RateAt, out var error);

        Assert.Null(p);
        Assert.Equal(expected, error);
    }

    [Fact]
    public void Builder_NoItemsOrWeight_DefaultsToOneUnitOneKg()
    {
        var job = AuJob();
        job.Items = null;
        job.WeightKg = null;

        var p = QuoteRatesRequestBuilder.Build(job, "AU", null, RateAt, out _);

        var pkg = Assert.Single(p!.Packages);
        Assert.Equal(1, pkg.Units);
        Assert.Equal(1.0, pkg.Kg);
    }

    // ── /rates response parsing ──────────────────────────────────────────

    [Fact]
    public void ParseResponse_ReadsSpeedAndAmount_CaseInsensitively()
    {
        var (rates, error) = QuoteRatesClient.ParseResponse(200, true,
            "{\"Rates\":[{\"SpeedId\":3,\"Amount\":12.5},{\"speedId\":4,\"amount\":20}]}");

        Assert.Null(error);
        Assert.Equal([new QuoteRate(3, 12.5m), new QuoteRate(4, 20m)], rates);
    }

    [Theory]
    [InlineData(404, false, "{\"message\":\"No Rates Found!\"}", "No Rates Found!")]
    [InlineData(400, false, "{\"errors\":{\"Error\":\"AU addresses require a 4-digit PostCode field\"}}", "AU addresses require a 4-digit PostCode field")]
    [InlineData(404, false, "", "No rates found")]
    [InlineData(500, false, "", "The rating service returned an error (500). Retry this job.")]
    [InlineData(200, true, "{\"rates\":[]}", "No rates found")]
    [InlineData(200, true, "not json", "The rating service sent an unreadable reply (200). Retry this job.")]
    public void ParseResponse_Failures_GiveAReadableMessage(int status, bool ok, string body, string expected)
    {
        var (rates, error) = QuoteRatesClient.ParseResponse(status, ok, body);

        Assert.Empty(rates);
        Assert.Equal(expected, error);
    }

    // ── Processor: one failure never stops the set ───────────────────────

    private sealed class FakeTenantFactory(Microsoft.EntityFrameworkCore.DbContextOptions<DespatchContext> opts)
        : ITenantDbContextFactory
    {
        public string? LastTenant;
        public DespatchContext CreateDbContextForTenant(string tenantId)
        {
            LastTenant = tenantId;
            return CockpitTestHarness.Context(opts);
        }
    }

    private static QuotePriceBatch Batch(int speedId = 3) => new(
        "42", "S",
        new RoutedOperations.Core.Application.Utilities.DfApiTokenClaims("Staff", 5, 9, 42, "conn", "Pacific/Auckland", "URG"),
        "AU", speedId, null, RateAt);

    private static void SetTokenEnv()
    {
        Environment.SetEnvironmentVariable("JWTSecretKey", new string('k', 40));
        Environment.SetEnvironmentVariable("ClaimsKey", Convert.ToBase64String(new byte[32]));
        Environment.SetEnvironmentVariable("Issuer", "test");
        Environment.SetEnvironmentVariable("Audience", "test");
    }

    [Fact]
    public async Task Processor_OneFailingJobDoesNotStopTheSet()
    {
        SetTokenEnv();
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await using (var seed = CockpitTestHarness.Context(opts))
        {
            seed.TblQuoteJobs.AddRange(AuJob(1), AuJob(2, toPostCode: "0801"), AuJob(3, toPostCode: "0802"));
            await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        }
        var rates = Substitute.For<IQuoteRatesClient>();
        rates.GetRatesAsync(Arg.Any<string>(), Arg.Any<QuoteRatesPayload>(), Arg.Any<CancellationToken>())
            .Returns(call =>
            {
                var payload = call.Arg<QuoteRatesPayload>();
                return payload.To.PostCode == "0801"
                    ? Task.FromResult<(IReadOnlyList<QuoteRate>, string?)>(([], "No Rates Found!"))
                    : Task.FromResult<(IReadOnlyList<QuoteRate>, string?)>(
                        ([new QuoteRate(2, 99m), new QuoteRate(3, 15.25m)], null));
            });
        var factory = new FakeTenantFactory(opts);

        await new QuotePriceProcessor(rates, factory).ProcessAsync(Batch(speedId: 3), CancellationToken.None);

        Assert.Equal("42", factory.LastTenant);
        await using var verify = CockpitTestHarness.Context(opts);
        var jobs = verify.TblQuoteJobs.OrderBy(j => j.QuoteJobId).ToList();
        Assert.Equal(15.25m, jobs[0].QuotedAmount);
        Assert.Equal(3, jobs[0].QuotedSpeedId);
        Assert.Null(jobs[1].QuotedAmount);
        Assert.Equal("No Rates Found!", jobs[1].QuoteError);
        Assert.Equal(15.25m, jobs[2].QuotedAmount);
        Assert.All(jobs, j => Assert.NotNull(j.QuotedUtc));
    }

    [Fact]
    public async Task Processor_ChosenServiceNotOffered_StoresAnErrorOnTheRow()
    {
        SetTokenEnv();
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await using (var seed = CockpitTestHarness.Context(opts))
        {
            seed.TblQuoteJobs.Add(AuJob(1));
            await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        }
        var rates = Substitute.For<IQuoteRatesClient>();
        rates.GetRatesAsync(Arg.Any<string>(), Arg.Any<QuoteRatesPayload>(), Arg.Any<CancellationToken>())
            .Returns(Task.FromResult<(IReadOnlyList<QuoteRate>, string?)>(([new QuoteRate(2, 99m)], null)));

        await new QuotePriceProcessor(rates, new FakeTenantFactory(opts)).ProcessAsync(Batch(speedId: 3), CancellationToken.None);

        await using var verify = CockpitTestHarness.Context(opts);
        var job = verify.TblQuoteJobs.Single();
        Assert.Null(job.QuotedAmount);
        Assert.Equal("The chosen service is not available for this job", job.QuoteError);
        Assert.NotNull(job.QuotedUtc);
    }

    [Fact]
    public async Task Processor_JobMissingAnAddress_IsErroredWithoutCallingTheApi()
    {
        SetTokenEnv();
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await using (var seed = CockpitTestHarness.Context(opts))
        {
            var job = AuJob(1);
            job.ToSuburb = null;
            seed.TblQuoteJobs.Add(job);
            await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        }
        var rates = Substitute.For<IQuoteRatesClient>();

        await new QuotePriceProcessor(rates, new FakeTenantFactory(opts)).ProcessAsync(Batch(), CancellationToken.None);

        await rates.DidNotReceiveWithAnyArgs().GetRatesAsync(default!, default!, Arg.Any<CancellationToken>());
        await using var verify = CockpitTestHarness.Context(opts);
        Assert.Equal("To suburb is missing", verify.TblQuoteJobs.Single().QuoteError);
    }

    [Fact]
    public async Task Processor_OnlyPendingJobsAreCalled()
    {
        SetTokenEnv();
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await using (var seed = CockpitTestHarness.Context(opts))
        {
            var done = AuJob(1);
            done.QuotedAmount = 8m;
            done.QuotedUtc = DateTime.UtcNow;
            seed.TblQuoteJobs.AddRange(done, AuJob(2));
            await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        }
        var rates = Substitute.For<IQuoteRatesClient>();
        rates.GetRatesAsync(Arg.Any<string>(), Arg.Any<QuoteRatesPayload>(), Arg.Any<CancellationToken>())
            .Returns(Task.FromResult<(IReadOnlyList<QuoteRate>, string?)>(([new QuoteRate(3, 5m)], null)));

        await new QuotePriceProcessor(rates, new FakeTenantFactory(opts)).ProcessAsync(Batch(), CancellationToken.None);

        await rates.Received(1).GetRatesAsync(Arg.Any<string>(), Arg.Any<QuoteRatesPayload>(), Arg.Any<CancellationToken>());
        await using var verify = CockpitTestHarness.Context(opts);
        Assert.Equal(8m, verify.TblQuoteJobs.Single(j => j.QuoteJobId == 1).QuotedAmount);
    }

    // ── Pricing service: validation, reset, summary ──────────────────────

    private static QuotePriceCaller Caller(string connection = "conn", string country = "AU") =>
        new(9, "Staff", "42", connection, "Pacific/Auckland", "URG", country);

    private static QuotePricingService NewService(
        Microsoft.EntityFrameworkCore.DbContextOptions<DespatchContext> opts, bool mayAct, QuotePriceQueue? queue = null)
    {
        var scope = Substitute.For<IBulkClientScope>();
        scope.CanActFor(Arg.Any<int>()).Returns(_ => (System.Linq.Expressions.Expression<Func<TucClient, bool>>)(c => mayAct));
        return new QuotePricingService(CockpitTestHarness.Factory(opts), scope, queue ?? new QuotePriceQueue());
    }

    private static async Task SeedClientAndJobs(
        Microsoft.EntityFrameworkCore.DbContextOptions<DespatchContext> opts, params TblQuoteJob[] jobs)
    {
        await using var seed = CockpitTestHarness.Context(opts);
        seed.TucClients.Add(new TucClient { UcclId = 5 });
        seed.TblQuoteJobs.AddRange(jobs);
        await seed.SaveChangesAsync();
    }

    [Fact]
    public async Task Start_ClientCallerMayNotActFor_IsRefused()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedClientAndJobs(opts, AuJob());

        var r = await NewService(opts, mayAct: false).StartAsync(new QuotePriceRequest("S", 5, 3, null, RateAt), Caller());

        Assert.Null(r.Started);
        Assert.Equal("You can't price for that customer. Pick another customer.", r.Error);
    }

    [Fact]
    public async Task Start_UnknownSet_IsRefused()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedClientAndJobs(opts);

        var r = await NewService(opts, mayAct: true).StartAsync(new QuotePriceRequest("nope", 5, 3, null, RateAt), Caller());

        Assert.Equal("Quote set not found", r.Error);
    }

    [Theory]
    [InlineData("", "AU", "Your session is missing tenant details. Sign in again.")]
    [InlineData("conn", "", "Your session is missing a country code. Sign in again.")]
    public async Task Start_SessionMissingTenantDetails_IsRefused(string connection, string country, string expected)
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedClientAndJobs(opts, AuJob());

        var r = await NewService(opts, mayAct: true)
            .StartAsync(new QuotePriceRequest("S", 5, 3, null, RateAt), Caller(connection, country));

        Assert.Equal(expected, r.Error);
    }

    [Fact]
    public async Task Start_ResetsOldResultsAndQueuesTheBatch()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        var old = AuJob();
        old.QuotedAmount = 9m;
        old.QuotedSpeedId = 3;
        old.QuotedUtc = DateTime.UtcNow;
        await SeedClientAndJobs(opts, old);
        var queue = new QuotePriceQueue();

        var r = await NewService(opts, mayAct: true, queue)
            .StartAsync(new QuotePriceRequest("S", 5, 3, 7, RateAt), Caller());

        Assert.Equal(1, r.Started!.Total);
        await using var verify = CockpitTestHarness.Context(opts);
        var job = verify.TblQuoteJobs.Single();
        Assert.Null(job.QuotedAmount);
        Assert.Null(job.QuotedUtc);
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(2));
        await foreach (var batch in queue.ReadAllAsync(cts.Token))
        {
            Assert.Equal("42", batch.TenantId);
            Assert.Equal(5, batch.TokenClaims.ClientId);
            Assert.Equal(7, batch.VehicleSizeId);
            break;
        }
    }

    [Fact]
    public async Task Start_RetryFailedOnly_KeepsGoodPricesAndResetsOnlyFailures()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        var good = AuJob(1);
        good.QuotedAmount = 9m;
        good.QuotedUtc = DateTime.UtcNow;
        var bad = AuJob(2);
        bad.QuoteError = "No Rates Found!";
        bad.QuotedUtc = DateTime.UtcNow;
        await SeedClientAndJobs(opts, good, bad);

        var r = await NewService(opts, mayAct: true)
            .StartAsync(new QuotePriceRequest("S", 5, 3, null, RateAt, RetryFailedOnly: true), Caller());

        Assert.Equal(1, r.Started!.Total);
        await using var verify = CockpitTestHarness.Context(opts);
        Assert.Equal(9m, verify.TblQuoteJobs.Single(j => j.QuoteJobId == 1).QuotedAmount);
        var reset = verify.TblQuoteJobs.Single(j => j.QuoteJobId == 2);
        Assert.Null(reset.QuoteError);
        Assert.Null(reset.QuotedUtc);
    }

    [Fact]
    public async Task Start_OverTheCap_IsRefused()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedClientAndJobs(opts,
            [.. Enumerable.Range(1, QuotePricingService.MaxJobsPerSet + 1).Select(i => AuJob(i))]);

        var r = await NewService(opts, mayAct: true).StartAsync(new QuotePriceRequest("S", 5, 3, null, RateAt), Caller());

        Assert.Equal($"A set can hold up to {QuotePricingService.MaxJobsPerSet} jobs. Split it into smaller sets.", r.Error);
    }

    [Fact]
    public async Task Start_SetAlreadyRunning_IsRefused()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        var running = AuJob();
        running.QueuedUtc = DateTime.UtcNow.AddMinutes(-1);
        await SeedClientAndJobs(opts, running);

        var r = await NewService(opts, mayAct: true).StartAsync(new QuotePriceRequest("S", 5, 3, null, RateAt), Caller());

        Assert.Null(r.Started);
        Assert.Equal("This set is already being priced. Wait for it to finish.", r.Error);
    }

    [Fact]
    public async Task Start_InterruptedRun_CanBeStartedAgain()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        var stale = AuJob();
        stale.QueuedUtc = DateTime.UtcNow.AddHours(-2); // the pod restarted mid-run
        await SeedClientAndJobs(opts, stale);

        var r = await NewService(opts, mayAct: true).StartAsync(new QuotePriceRequest("S", 5, 3, null, RateAt), Caller());

        Assert.Equal(1, r.Started!.Total);
    }

    [Fact]
    public async Task Start_QueueFull_LeavesThePreviousPricesAlone()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        var priced = AuJob();
        priced.QuotedAmount = 9m;
        priced.QuotedSpeedId = 3;
        priced.QuotedUtc = DateTime.UtcNow.AddMinutes(-10);
        await SeedClientAndJobs(opts, priced);
        var queue = new QuotePriceQueue();
        while (queue.TryEnqueue(Batch())) { }

        var r = await NewService(opts, mayAct: true, queue)
            .StartAsync(new QuotePriceRequest("S", 5, 3, null, RateAt), Caller());

        Assert.Equal("Pricing is busy. Try again in a moment.", r.Error);
        await using var verify = CockpitTestHarness.Context(opts);
        var job = verify.TblQuoteJobs.Single();
        Assert.Equal(9m, job.QuotedAmount);
        Assert.NotNull(job.QuotedUtc);
        Assert.Null(job.QueuedUtc);
    }

    [Fact]
    public async Task Start_RetryFailedOnly_AlsoPicksUpRowsNeverPriced()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        var good = AuJob(1);
        good.QuotedAmount = 9m;
        good.QuotedUtc = DateTime.UtcNow;
        await SeedClientAndJobs(opts, good, AuJob(2));

        var r = await NewService(opts, mayAct: true)
            .StartAsync(new QuotePriceRequest("S", 5, 3, null, RateAt, RetryFailedOnly: true), Caller());

        Assert.Equal(1, r.Started!.Total);
    }

    [Fact]
    public async Task Start_NonNumericTenant_IsRefusedBeforeAnythingChanges()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        var priced = AuJob();
        priced.QuotedAmount = 9m;
        priced.QuotedUtc = DateTime.UtcNow;
        await SeedClientAndJobs(opts, priced);

        var r = await NewService(opts, mayAct: true).StartAsync(
            new QuotePriceRequest("S", 5, 3, null, RateAt), Caller() with { TenantId = "abc" });

        Assert.Equal("Your session has an invalid tenant. Sign in again.", r.Error);
        await using var verify = CockpitTestHarness.Context(opts);
        Assert.Equal(9m, verify.TblQuoteJobs.Single().QuotedAmount);
    }

    [Fact]
    public async Task GetResults_RunningCountsOnlyQueuedUnfinishedRows()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        var queued = AuJob(1);
        queued.QueuedUtc = DateTime.UtcNow;
        await SeedClientAndJobs(opts, queued, AuJob(2));

        var results = await NewService(opts, mayAct: true).GetResultsAsync("S");

        Assert.Equal(2, results.Summary.Pending);
        Assert.Equal(1, results.Summary.Running);
    }

    [Fact]
    public void ParseResponse_MalformedEntries_AreSkippedNotThrown()
    {
        var (rates, error) = QuoteRatesClient.ParseResponse(200, true,
            "{\"rates\":[{\"speedId\":\"3\",\"amount\":null},{\"speedId\":4,\"amount\":7.5}]}");

        Assert.Null(error);
        Assert.Equal([new QuoteRate(4, 7.5m)], rates);

        var (none, noneError) = QuoteRatesClient.ParseResponse(200, true, "{\"rates\":[{\"speedId\":\"3\",\"amount\":null}]}");
        Assert.Empty(none);
        Assert.Equal("No rates found", noneError);
    }

    [Fact]
    public async Task Processor_PerCallTimeout_StoresATimeoutMessage()
    {
        SetTokenEnv();
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await using (var seed = CockpitTestHarness.Context(opts))
        {
            seed.TblQuoteJobs.Add(AuJob());
            await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        }
        var rates = Substitute.For<IQuoteRatesClient>();
        rates.GetRatesAsync(Arg.Any<string>(), Arg.Any<QuoteRatesPayload>(), Arg.Any<CancellationToken>())
            .Returns<Task<(IReadOnlyList<QuoteRate>, string?)>>(_ => throw new OperationCanceledException());

        await new QuotePriceProcessor(rates, new FakeTenantFactory(opts)).ProcessAsync(Batch(), CancellationToken.None);

        await using var verify = CockpitTestHarness.Context(opts);
        var job = verify.TblQuoteJobs.Single();
        Assert.Equal("The rating service timed out. Retry this job.", job.QuoteError);
        Assert.NotNull(job.QuotedUtc);
    }

    // ── Upload validation ────────────────────────────────────────────────

    private static QuoteJobUploadRow UploadRow(string? customer = "C", string? suburb = "Darwin") =>
        new(customer, "1 A St", "2 B St", "0800", "0801", suburb, suburb, null, null, null, null, null, null, null, null, null, false);

    [Fact]
    public async Task ValidateUpload_TooManyJobsForOneSet_IsRefused()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        var svc = new QuoteService(CockpitTestHarness.Factory(opts));
        var rows = Enumerable.Range(0, QuotePricingService.MaxJobsPerSet + 1).Select(_ => UploadRow()).ToList();

        var problem = await svc.ValidateUploadAsync(new QuoteUploadRequest("S", rows));

        Assert.Contains("up to 1000 jobs", problem);
    }

    [Fact]
    public async Task ValidateUpload_ValueLongerThanItsColumn_NamesTheRow()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        var svc = new QuoteService(CockpitTestHarness.Factory(opts));
        var rows = new List<QuoteJobUploadRow> { UploadRow(), UploadRow(suburb: new string('x', 101)) };

        var problem = await svc.ValidateUploadAsync(new QuoteUploadRequest("S", rows));

        Assert.Equal("Row 2: From suburb is over 100 characters. Shorten it and upload again.", problem);
        Assert.Null(await svc.ValidateUploadAsync(new QuoteUploadRequest("S", [UploadRow()])));
    }

    [Fact]
    public void Summarise_CountsPricedFailedAndPending_AndAveragesPricedOnly()
    {
        var jobs = new List<QuoteJobResult>
        {
            new(1, null, null, null, null, 10m, 3, null, false),
            new(2, null, null, null, null, 15m, 3, null, false),
            new(3, null, null, null, null, null, null, "No Rates Found!", false),
            new(4, null, null, null, null, null, null, null, true)
        };

        var s = QuotePricingService.Summarise(jobs);

        Assert.Equal(new QuoteResultsSummary(4, 2, 1, 1, 25m, 12.5m, 0), s);
    }

    [Fact]
    public async Task GetResults_ReturnsRowsWithPendingFlag()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        var priced = AuJob(1);
        priced.QuotedAmount = 10m;
        priced.QuotedSpeedId = 3;
        priced.QuotedUtc = DateTime.UtcNow;
        await SeedClientAndJobs(opts, priced, AuJob(2));

        var res = await NewService(opts, mayAct: true).GetResultsAsync("S");

        Assert.Equal(2, res.Jobs.Count);
        Assert.False(res.Jobs[0].Pending);
        Assert.True(res.Jobs[1].Pending);
        Assert.Equal("0800", res.Jobs[0].ToPostCode);
        Assert.Equal(1, res.Summary.Priced);
        Assert.Equal(1, res.Summary.Pending);
    }

    // ── Pricing settings: refuse early, plain message, names only in logs ──

    private static void WithEnv(string name, string? value, Action body)
    {
        var old = Environment.GetEnvironmentVariable(name);
        Environment.SetEnvironmentVariable(name, value);
        try { body(); }
        finally { Environment.SetEnvironmentVariable(name, old); }
    }

    private static async Task WithEnvAsync(string name, string? value, Func<Task> body)
    {
        var old = Environment.GetEnvironmentVariable(name);
        Environment.SetEnvironmentVariable(name, value);
        try { await body(); }
        finally { Environment.SetEnvironmentVariable(name, old); }
    }

    [Theory]
    [InlineData("JWTSecretKey")]
    [InlineData("WebAPIUrl")]
    [InlineData("ClaimsKey")]
    [InlineData("Issuer")]
    [InlineData("Audience")]
    public async Task Start_WhenASettingIsMissing_FailsWithoutQueuing(string setting)
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        var priced = AuJob();
        priced.QuotedAmount = 9m;
        priced.QuotedUtc = DateTime.UtcNow.AddMinutes(-10);
        await SeedClientAndJobs(opts, priced);
        var queue = new QuotePriceQueue();

        await WithEnvAsync(setting, null, async () =>
        {
            var r = await NewService(opts, mayAct: true, queue)
                .StartAsync(new QuotePriceRequest("S", 5, 3, null, RateAt), Caller());

            Assert.Null(r.Started);
            Assert.Equal(QuotePricingService.PricingNotConfigured, r.Error);
        });

        await using var verify = CockpitTestHarness.Context(opts);
        var job = verify.TblQuoteJobs.Single();
        Assert.Equal(9m, job.QuotedAmount);
        Assert.Null(job.QueuedUtc);
        // Nothing was queued: a marker batch is the first thing read back.
        var marker = Batch() with { QuoteSetCode = "marker" };
        Assert.True(queue.TryEnqueue(marker));
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(2));
        await foreach (var b in queue.ReadAllAsync(cts.Token))
        {
            Assert.Equal("marker", b.QuoteSetCode);
            break;
        }
    }

    [Fact]
    public void MissingSettings_AllPresent_IsEmpty()
    {
        Assert.Empty(RoutedOperations.Core.Application.Utilities.DfApiTokenMinter.MissingSettings());
    }

    [Fact]
    public void MissingSettings_ReportsShortSecretBadClaimsKeyAndBlankIssuer()
    {
        WithEnv("JWTSecretKey", "short", () =>
        WithEnv("ClaimsKey", "not base64!", () =>
        WithEnv("Issuer", " ", () =>
        {
            var missing = RoutedOperations.Core.Application.Utilities.DfApiTokenMinter.MissingSettings();
            Assert.Equal(["JWTSecretKey", "ClaimsKey", "Issuer"], missing);
        })));
        // Valid base64 but not an AES key length.
        WithEnv("ClaimsKey", Convert.ToBase64String(new byte[10]), () =>
            Assert.Equal(["ClaimsKey"], RoutedOperations.Core.Application.Utilities.DfApiTokenMinter.MissingSettings()));
    }

    private static async Task<TblQuoteJob[]> RunProcessorWith(string setting, string? value)
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await using (var seed = CockpitTestHarness.Context(opts))
        {
            seed.TblQuoteJobs.AddRange(AuJob(1), AuJob(2, toPostCode: "0801"));
            await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        }
        var rates = Substitute.For<IQuoteRatesClient>();
        await WithEnvAsync(setting, value, () =>
            new QuotePriceProcessor(rates, new FakeTenantFactory(opts)).ProcessAsync(Batch(), CancellationToken.None));
        await rates.DidNotReceiveWithAnyArgs().GetRatesAsync(default!, default!, Arg.Any<CancellationToken>());
        await using var verify = CockpitTestHarness.Context(opts);
        return [.. verify.TblQuoteJobs.OrderBy(j => j.QuoteJobId)];
    }

    [Fact]
    public async Task Processor_ClaimsKeyNotBase64_MarksEveryRowFailed()
    {
        var jobs = await RunProcessorWith("ClaimsKey", "not base64!");

        Assert.All(jobs, j =>
        {
            Assert.NotNull(j.QuotedUtc);
            Assert.Equal(QuotePricingService.PricingNotConfigured, j.QuoteError);
        });
    }

    [Fact]
    public async Task Processor_MintFails_StoresPlainMessageNotVariableName()
    {
        var jobs = await RunProcessorWith("JWTSecretKey", null);

        Assert.All(jobs, j =>
        {
            Assert.Equal(QuotePricingService.PricingNotConfigured, j.QuoteError);
            Assert.DoesNotContain("JWTSecretKey", j.QuoteError);
        });
    }

    [Fact]
    public async Task GetResults_ReturnsToContact()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        var job = AuJob();
        job.ToContact = "Front desk";
        await SeedClientAndJobs(opts, job);

        var res = await NewService(opts, mayAct: true).GetResultsAsync("S");

        Assert.Equal("Front desk", Assert.Single(res.Jobs).ToContact);
    }
}
