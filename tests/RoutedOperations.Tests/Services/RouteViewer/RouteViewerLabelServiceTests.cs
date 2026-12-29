// What RouteViewerLabelService hands to the label package, and which
// template it picks. Ticket #855 (Medical prod, Nov 2026):
//
//   * Print Run on a routed run printed the wrong set of jobs because the
//     service dropped the filters the operator had picked and the package
//     searched by leg number instead of by the jobs on screen.
//   * Single Print on a Will Call job returned 501 because Medical's only
//     AlertTemplate is a bulk-type template and the job-label chain never
//     looked at it.
//
// IAlertLabelService is substituted and the request it receives is captured,
// so these run on the EF InMemory store with no SQL Server.

using DeliverDifferent.AlertLabel.Data.Services;
using DeliverDifferent.AlertLabel.Data.Models;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.RouteViewer;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.RouteViewer;

public class RouteViewerLabelServiceTests
{
    private const int TemplateTypeOrderNotification = 1;
    private const int TemplateTypeLabel = 2;

    private sealed class Fixture
    {
        public required RouteViewerLabelService Sut { get; init; }
        public required IAlertLabelService Alert { get; init; }
        public AlertLabelRequest? Captured { get; set; }
    }

    // templates: (id, type). Settings row is always seeded so the default
    // label ids can be null the way Medical prod has them.
    private static Fixture NewFixture(
        (int Id, int Type)[] templates,
        int? defaultJobLabelId = null,
        int? defaultBulkLabelId = null,
        Action<DynamicDespatchDbContext>? seed = null,
        Dictionary<int, int>? clientTemplates = null,
        INpScopeGuard? npScopeGuard = null,
        ILogger<RouteViewerLabelService>? logger = null)
    {
        var opts = RouteViewerTestHarness.NewOptions();
        using (var ctx = RouteViewerTestHarness.Context(opts))
        {
            foreach (var (id, type) in templates)
                ctx.AlertTemplates.Add(new AlertTemplate { Id = id, Name = $"T{id}", TemplateType = type, PageSizeId = 4 });
            ctx.TblSettings.Add(new TblSetting
            {
                SettingId = 1,
                DefaultJobLabelId = defaultJobLabelId,
                DefaultBulkLabelId = defaultBulkLabelId
            });
            seed?.Invoke(ctx);
            ctx.SaveChanges();
        }

        var resolver = Substitute.For<INpScopeResolver>();
        resolver.ResolveAsync().Returns(new NpScope(true, null));
        var factory = RouteViewerTestHarness.Factory(opts);
        var alert = Substitute.For<IAlertLabelService>();
        Fixture? fx = null;
        alert.GeneratePdfAsync(Arg.Any<AlertLabelRequest>())
            .Returns(ci => { fx!.Captured = ci.Arg<AlertLabelRequest>(); return Task.FromResult(new byte[] { 1 }); });

        fx = new Fixture
        {
            Alert = alert,
            Sut = new RouteViewerLabelService(
                factory,
                alert,
                new FakeLabelTemplateResolver(factory, clientTemplates),
                resolver,
                npScopeGuard ?? Substitute.For<INpScopeGuard>(),
                new HttpClient(),
                logger ?? NullLogger<RouteViewerLabelService>.Instance)
        };
        return fx;
    }

    // Medical prod shape: one AlertTemplate (Id 1, bulk type), both
    // tblSetting defaults NULL, Commingle Route (421) carries LabelId = 1,
    // Will Call (423) carries none.
    private static void SeedMedicalJobs(DynamicDespatchDbContext ctx)
    {
        ctx.TucJobTypes.Add(new TucJobType { UcjtId = 421, LabelId = 1 });
        ctx.TucJobTypes.Add(new TucJobType { UcjtId = 423, LabelId = null });
        ctx.TucJobs.Add(new TucJob { UcjbId = 17960, UcjbNumber = "P5543DEL", UcjbSpeed = 421, UcjbVoid = false });
        ctx.TucJobs.Add(new TucJob { UcjbId = 20857, UcjbNumber = "E896WILLDEL", UcjbSpeed = 423, UcjbVoid = false });
    }

    // ── Single job template chain ───────────────────────────────────────

    [Fact]
    public async Task SingleJob_SpeedHasLabel_UsesTheSpeedLabel()
    {
        var fx = NewFixture([(1, TemplateTypeLabel)], seed: SeedMedicalJobs);

        await fx.Sut.GetSingleJobLabelAsync(17960);

        Assert.Equal(1, fx.Captured!.TemplateId);
        Assert.Equal(7, fx.Captured.Mode);
        Assert.Equal(17960, fx.Captured.JobId);
    }

    [Fact]
    public async Task SingleJob_WillCall_OnlyBulkTemplate_NoDefaults_UsesTheBulkTemplate()
    {
        // Was HTTP 501 "No AlertTemplate of TemplateType=1 configured" on
        // Medical prod (E896WILLDEL). The tenant's only template prints it.
        var fx = NewFixture([(1, TemplateTypeLabel)], seed: SeedMedicalJobs);

        await fx.Sut.GetSingleJobLabelAsync(20857);

        Assert.Equal(1, fx.Captured!.TemplateId);
        Assert.Equal(7, fx.Captured.Mode);
        Assert.Equal(20857, fx.Captured.JobId);
    }

    [Fact]
    public async Task SingleJob_PrefersDefaultJobLabel_OverFirstJobTemplate()
    {
        var fx = NewFixture([(1, TemplateTypeOrderNotification), (5, TemplateTypeOrderNotification), (9, TemplateTypeLabel)
            ],
            defaultJobLabelId: 5, defaultBulkLabelId: 9, seed: SeedMedicalJobs);

        await fx.Sut.GetSingleJobLabelAsync(20857);

        Assert.Equal(5, fx.Captured!.TemplateId);
    }

    [Fact]
    public async Task SingleJob_NoJobDefault_UsesFirstLabelTemplate_NeverAnOrderNotification()
    {
        // Ids 4 and 7 are order notifications (type 1) and sort ahead of the
        // label (id 9); the old chain picked 4 for a job label.
        var fx = NewFixture([(9, TemplateTypeLabel), (7, TemplateTypeOrderNotification), (4, TemplateTypeOrderNotification)
            ],
            seed: SeedMedicalJobs);

        await fx.Sut.GetSingleJobLabelAsync(20857);

        Assert.Equal(9, fx.Captured!.TemplateId);
    }

    [Fact]
    public async Task SingleBulk_NoBulkDefault_UsesFirstLabelTemplate_NeverAnOrderNotification()
    {
        var fx = NewFixture([(3, TemplateTypeOrderNotification), (9, TemplateTypeLabel)], seed: ctx =>
        {
            ctx.TucJobTypes.Add(new TucJobType { UcjtId = 423, LabelId = null });
            ctx.TblBulkJobs.Add(new TblBulkJob { BulkJobId = 10, ClientId = 1, Speed = 423, Void = false });
        });

        await fx.Sut.GetSingleBulkLabelAsync(10);

        Assert.Equal(9, fx.Captured!.TemplateId);
    }

    [Fact]
    public async Task SingleJob_OnlyOrderNotificationTemplates_LastResortStillPrints()
    {
        var fx = NewFixture([(3, TemplateTypeOrderNotification)], seed: SeedMedicalJobs);

        await fx.Sut.GetSingleJobLabelAsync(20857);

        Assert.Equal(3, fx.Captured!.TemplateId);
    }

    [Fact]
    public async Task SingleJob_NoJobDefault_UsesFirstLabelTemplate_BeforeTheBulkDefault()
    {
        var fx = NewFixture([(2, TemplateTypeLabel), (3, TemplateTypeLabel)],
            defaultBulkLabelId: 3, seed: SeedMedicalJobs);

        await fx.Sut.GetSingleJobLabelAsync(20857);

        Assert.Equal(2, fx.Captured!.TemplateId);
    }

    [Fact]
    public async Task SingleJob_SpeedLabelPointsAtMissingTemplate_FallsBackToTheChain()
    {
        var fx = NewFixture([(2, TemplateTypeLabel)], seed: ctx =>
        {
            ctx.TucJobTypes.Add(new TucJobType { UcjtId = 500, LabelId = 99 });
            ctx.TucJobs.Add(new TucJob { UcjbId = 1, UcjbNumber = "J1", UcjbSpeed = 500, UcjbVoid = false });
        });

        await fx.Sut.GetSingleJobLabelAsync(1);

        Assert.Equal(2, fx.Captured!.TemplateId);
    }

    [Fact]
    public async Task BulkRun_OnlyJobTemplates_UsesDefaultJobLabel()
    {
        // Bulk chain mirrors the job chain: no bulk template on the tenant
        // falls back to the job default rather than failing.
        var fx = NewFixture([(6, TemplateTypeOrderNotification), (8, TemplateTypeOrderNotification)], defaultJobLabelId: 8);

        await fx.Sut.GetBulkLabelsAsync(new LabelRequest { BookDate = new DateTime(2026, 11, 4) });

        Assert.Equal(8, fx.Captured!.TemplateId);
    }

    // ── Client label template ───────────────────────────────────────────

    // Client 77 has template 20 (bulk-type is fine: the client template
    // serves job and bulk labels alike). Speed 421 carries label 1.
    private static void SeedClientJobs(DynamicDespatchDbContext ctx)
    {
        ctx.TucJobTypes.Add(new TucJobType { UcjtId = 421, LabelId = 1 });
        ctx.TucJobs.Add(new TucJob { UcjbId = 1, UcjbNumber = "WITH", UcjbSpeed = 421, UcjbClientId = 77, UcjbVoid = false });
        ctx.TucJobs.Add(new TucJob { UcjbId = 2, UcjbNumber = "WITHOUT", UcjbSpeed = 421, UcjbClientId = 78, UcjbVoid = false });
        ctx.TblBulkJobs.Add(new TblBulkJob { BulkJobId = 10, ClientId = 77, Speed = 421, Void = false });
        ctx.TblBulkJobs.Add(new TblBulkJob { BulkJobId = 11, ClientId = 78, Speed = 421, Void = false });
    }

    private static Fixture ClientFixture(int? defaultJobLabelId = null, int? defaultBulkLabelId = null) =>
        NewFixture([(1, TemplateTypeOrderNotification), (20, TemplateTypeOrderNotification), (5, TemplateTypeOrderNotification), (6, TemplateTypeLabel)
            ],
            defaultJobLabelId, defaultBulkLabelId, SeedClientJobs, new Dictionary<int, int> { [77] = 20 });

    [Fact]
    public async Task SingleJob_ClientTemplate_BeatsTheSpeedLabel()
    {
        var fx = ClientFixture(defaultJobLabelId: 5);

        await fx.Sut.GetSingleJobLabelAsync(1);

        Assert.Equal(20, fx.Captured!.TemplateId);
    }

    [Fact]
    public async Task SingleJob_ClientWithoutTemplate_KeepsSpeedThenDefault()
    {
        var fx = ClientFixture(defaultJobLabelId: 5);

        await fx.Sut.GetSingleJobLabelAsync(2);
        Assert.Equal(1, fx.Captured!.TemplateId);

        var noSpeedLabel = NewFixture([(5, TemplateTypeOrderNotification)], defaultJobLabelId: 5, seed: ctx =>
        {
            ctx.TucJobTypes.Add(new TucJobType { UcjtId = 421, LabelId = null });
            ctx.TucJobs.Add(new TucJob { UcjbId = 2, UcjbNumber = "WITHOUT", UcjbSpeed = 421, UcjbClientId = 78, UcjbVoid = false });
        });
        await noSpeedLabel.Sut.GetSingleJobLabelAsync(2);
        Assert.Equal(5, noSpeedLabel.Captured!.TemplateId);
    }

    [Fact]
    public async Task SingleJob_ClientWithoutTemplate_NoDefaults_StillUsesTheFallbackChain()
    {
        var fx = NewFixture([(4, TemplateTypeOrderNotification), (2, TemplateTypeLabel)], seed: ctx =>
        {
            ctx.TucJobTypes.Add(new TucJobType { UcjtId = 421, LabelId = null });
            ctx.TucJobs.Add(new TucJob { UcjbId = 2, UcjbNumber = "WITHOUT", UcjbSpeed = 421, UcjbClientId = 78, UcjbVoid = false });
        });

        await fx.Sut.GetSingleJobLabelAsync(2);

        Assert.Equal(2, fx.Captured!.TemplateId);
    }

    [Fact]
    public async Task SingleBulk_ClientTemplate_BeatsTheSpeedLabel_AndNoTemplateKeepsToday()
    {
        var fx = ClientFixture(defaultBulkLabelId: 6);

        await fx.Sut.GetSingleBulkLabelAsync(10);
        Assert.Equal(20, fx.Captured!.TemplateId);
        Assert.Equal(2, fx.Captured.Mode);

        await fx.Sut.GetSingleBulkLabelAsync(11);
        Assert.Equal(1, fx.Captured.TemplateId);
    }

    [Fact]
    public async Task Lhp_ClientTemplate_WinsOverTheDefaultBulkTemplate()
    {
        var fx = ClientFixture(defaultBulkLabelId: 6);

        await fx.Sut.GetLhpJobLabelAsync(1);

        Assert.Equal(20, fx.Captured!.TemplateId);
        Assert.Equal(7, fx.Captured.Mode);
    }

    [Fact]
    public async Task Lhp_ClientWithoutTemplate_UsesTheDefaultBulkTemplate_NotTheSpeedLabel()
    {
        var fx = ClientFixture(defaultBulkLabelId: 6);

        await fx.Sut.GetLhpJobLabelAsync(2);

        Assert.Equal(6, fx.Captured!.TemplateId);
    }

    // ── Single / LHP print mode (UC #871) ───────────────────────────────
    //
    // Mode 1 renders the parent row as one page with QR = the parent's bare
    // number (E982WILL) and an empty item number ("/1"). The driver app only
    // accepts the parent's tucJobItems barcodes (E982WILL-1..N), so pickup
    // failed. Mode 7 joins ISNULL(ParentID, JobID) and prints one page per
    // parent item with the item barcode as the QR.
    //
    // Mode 9 is not used: every Medical routed leg (DEL, LHP, LHn) is
    // relationship type 20 with ParentID = the real parent tucJob, and Mode 9
    // treats a type 20 job as its own parent. Legs have no items, so Mode 9
    // would print one page with QR = E982WILLDEL. The family below is the
    // Medical staging shape (14 Dec 2026): 29712 E982WILL is rel 19 with
    // ParentID = itself, its legs are rel 20 pointing at 29712.

    private const int RelParent = 19;
    private const int RelLeg = 20;

    private static Fixture MedicalFamilyFixture() => NewFixture([(1, TemplateTypeLabel)], seed: ctx =>
    {
        ctx.TucJobs.Add(new TucJob { UcjbId = 29712, UcjbNumber = "E982WILL", ParentId = 29712, JobRelationshipTypeId = RelParent, UcjbVoid = false });
        ctx.TucJobs.Add(new TucJob { UcjbId = 29713, UcjbNumber = "E982WILLDEL", ParentId = 29712, JobRelationshipTypeId = RelLeg, UcjbVoid = false });
        ctx.TucJobs.Add(new TucJob { UcjbId = 29707, UcjbNumber = "E982WILLLHP", ParentId = 29712, JobRelationshipTypeId = RelLeg, UcjbVoid = false });
        ctx.TucJobs.Add(new TucJob { UcjbId = 29708, UcjbNumber = "E982WILLLH1", ParentId = 29712, JobRelationshipTypeId = RelLeg, UcjbVoid = false });
        ctx.TucJobs.Add(new TucJob { UcjbId = 40001, UcjbNumber = "J900", UcjbVoid = false });
    });

    [Theory]
    [InlineData(29712)] // parent
    [InlineData(29713)] // DEL leg (rel 20)
    [InlineData(29708)] // LHn leg (rel 20), printed through the job endpoint
    [InlineData(40001)] // standalone job, no parent
    public async Task SingleJob_AnyJobShape_UsesMode7_NeverLegMode9(int jobId)
    {
        var fx = MedicalFamilyFixture();

        await fx.Sut.GetSingleJobLabelAsync(jobId);

        Assert.Equal(7, fx.Captured!.Mode);
        // Mode 9 makes a rel 20 leg its own parent; legs have no items, so it prints the leg number.
        Assert.NotEqual(9, fx.Captured.Mode);
        Assert.Equal(jobId, fx.Captured.JobId);
    }

    [Fact]
    public async Task Lhp_Leg_UsesMode7_NeverLegMode9()
    {
        var fx = MedicalFamilyFixture();

        await fx.Sut.GetLhpJobLabelAsync(29707);

        Assert.Equal(7, fx.Captured!.Mode);
        // Mode 9 makes a rel 20 leg its own parent; legs have no items, so it prints the leg number.
        Assert.NotEqual(9, fx.Captured.Mode);
        Assert.Equal(29707, fx.Captured.JobId);
    }

    // ── Parent link guard (UC #1257) ────────────────────────────────────
    //
    // Mode 7 prints the items of ISNULL(ParentID, JobID) and only checks the
    // printed job for void. A job whose ParentID points at a void job printed
    // that void job's label, with no warning, and the driver scanned the
    // wrong barcodes. The service now refuses before the package is called.
    // Everything that is not "parent exists and is void" must still print,
    // or valid jobs stop getting labels.

    private static Fixture ParentLinkFixture(
        INpScopeGuard? npScopeGuard = null, ILogger<RouteViewerLabelService>? logger = null) =>
        NewFixture([(1, TemplateTypeLabel)], npScopeGuard: npScopeGuard, logger: logger, seed: ctx =>
        {
            // 500 is void; 501 and 502 point at it (502 for the LHP endpoint).
            ctx.TucJobs.Add(new TucJob { UcjbId = 500, UcjbNumber = "E500", UcjbVoid = true });
            ctx.TucJobs.Add(new TucJob { UcjbId = 501, UcjbNumber = "E501DEL", ParentId = 500, UcjbVoid = false });
            ctx.TucJobs.Add(new TucJob { UcjbId = 502, UcjbNumber = "E501LHP", ParentId = 500, UcjbVoid = false });
            // Valid parent and its leg.
            ctx.TucJobs.Add(new TucJob { UcjbId = 600, UcjbNumber = "E600", UcjbVoid = false });
            ctx.TucJobs.Add(new TucJob { UcjbId = 601, UcjbNumber = "E600DEL", ParentId = 600, UcjbVoid = false });
            // Urgent return leg: a different number prefix under a valid parent.
            ctx.TucJobs.Add(new TucJob { UcjbId = 10411, UcjbNumber = "E10411O", UcjbVoid = false });
            ctx.TucJobs.Add(new TucJob { UcjbId = 10412, UcjbNumber = "E10411T2", ParentId = 10411, UcjbVoid = false });
            // No parent, self parent, parent that is in neither table.
            ctx.TucJobs.Add(new TucJob { UcjbId = 700, UcjbNumber = "J700", UcjbVoid = false });
            ctx.TucJobs.Add(new TucJob { UcjbId = 701, UcjbNumber = "J701", ParentId = 701, UcjbVoid = false });
            ctx.TucJobs.Add(new TucJob { UcjbId = 702, UcjbNumber = "J702", ParentId = 99999, UcjbVoid = false });
        });

    [Fact]
    public async Task SingleJob_ParentVoid_Refuses_NothingSentToPackage()
    {
        var fx = ParentLinkFixture();

        var ex = await Assert.ThrowsAsync<LabelParentLinkException>(() => fx.Sut.GetSingleJobLabelAsync(501));

        Assert.Equal("This job's parent link looks wrong. No label printed.", ex.Message);
        await fx.Alert.DidNotReceive().GeneratePdfAsync(Arg.Any<AlertLabelRequest>());
    }

    [Fact]
    public async Task Lhp_ParentVoid_Refuses_NothingSentToPackage()
    {
        var fx = ParentLinkFixture();

        var ex = await Assert.ThrowsAsync<LabelParentLinkException>(() => fx.Sut.GetLhpJobLabelAsync(502));

        Assert.Equal("This job's parent link looks wrong. No label printed.", ex.Message);
        await fx.Alert.DidNotReceive().GeneratePdfAsync(Arg.Any<AlertLabelRequest>());
    }

    [Fact]
    public async Task ParentVoid_Refusal_LogsWarningWithJobIdAndParentId()
    {
        // Ops need both ids to find and fix the bad link.
        var log = new ListLogger();
        var fx = ParentLinkFixture(logger: log);

        await Assert.ThrowsAsync<LabelParentLinkException>(() => fx.Sut.GetSingleJobLabelAsync(501));

        var warning = Assert.Single(log.Entries, e => e.Level == LogLevel.Warning);
        Assert.Contains("501", warning.Message);
        Assert.Contains("500", warning.Message);
    }

    [Fact]
    public async Task ParentVoid_NpOutOfScope_ScopeRefusalWins()
    {
        // The scope check runs first, so an NP never learns anything about a
        // job outside their scope, not even that its parent link is bad.
        var guard = Substitute.For<INpScopeGuard>();
        guard.EnsureTucJobInScopeAsync(Arg.Any<int>()).Returns<Task>(_ => throw new NpLabelScopeException());
        var fx = ParentLinkFixture(npScopeGuard: guard);

        await Assert.ThrowsAsync<NpLabelScopeException>(() => fx.Sut.GetSingleJobLabelAsync(501));
        await Assert.ThrowsAsync<NpLabelScopeException>(() => fx.Sut.GetLhpJobLabelAsync(502));
        await fx.Alert.DidNotReceive().GeneratePdfAsync(Arg.Any<AlertLabelRequest>());
    }

    [Theory]
    [InlineData(601)]   // valid parent
    [InlineData(10412)] // return leg E10411T2 under E10411O
    [InlineData(700)]   // no parent
    [InlineData(701)]   // parent is itself
    [InlineData(702)]   // parent in neither table: package prints nothing, as today
    public async Task SingleJob_ParentLinkNotVoid_StillReachesThePackage(int jobId)
    {
        var fx = ParentLinkFixture();

        await fx.Sut.GetSingleJobLabelAsync(jobId);

        Assert.Equal(jobId, fx.Captured!.JobId);
        Assert.Equal(7, fx.Captured.Mode);
    }

    [Theory]
    [InlineData(601)]
    [InlineData(10412)]
    [InlineData(700)]
    [InlineData(701)]
    [InlineData(702)]
    public async Task Lhp_ParentLinkNotVoid_StillReachesThePackage(int jobId)
    {
        var fx = ParentLinkFixture();

        await fx.Sut.GetLhpJobLabelAsync(jobId);

        Assert.Equal(jobId, fx.Captured!.JobId);
        Assert.Equal(7, fx.Captured.Mode);
    }

    [Fact]
    public async Task SingleJob_PrintedJobNotFound_StillReachesThePackage()
    {
        var fx = ParentLinkFixture();

        await fx.Sut.GetSingleJobLabelAsync(424242);

        Assert.Equal(424242, fx.Captured!.JobId);
    }

    private sealed class ListLogger : ILogger<RouteViewerLabelService>
    {
        public List<(LogLevel Level, string Message)> Entries { get; } = [];

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception,
            Func<TState, Exception?, string> formatter) =>
            Entries.Add((logLevel, formatter(state, exception)));
    }

    [Fact]
    public async Task SingleJob_NoTemplatesAtAll_ThrowsWithOpsMessage()
    {
        // Cheetah prod shape: zero AlertTemplate rows. Still 501, but the
        // message now tells ops what to configure.
        var fx = NewFixture([], seed: SeedMedicalJobs);

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => fx.Sut.GetSingleJobLabelAsync(17960));
        Assert.Contains("No label template is configured", ex.Message);
        await fx.Alert.DidNotReceive().GeneratePdfAsync(Arg.Any<AlertLabelRequest>());
    }

    [Fact]
    public async Task BulkRun_NoTemplatesAtAll_Throws()
    {
        var fx = NewFixture([]);

        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            fx.Sut.GetBulkLabelsAsync(new LabelRequest { BookDate = new DateTime(2026, 11, 4) }));
        await fx.Alert.DidNotReceive().GeneratePdfAsync(Arg.Any<AlertLabelRequest>());
    }

    // ── Bulk run request pass-through ───────────────────────────────────

    [Fact]
    public async Task BulkRun_Mode4_PassesSpeedBulkJobIdsAndSort()
    {
        // Was: SpeedIds and BulkJobIds dropped, so the Speed filter and the
        // jobs on screen made no difference to a bulk-run print.
        var fx = NewFixture([(1, TemplateTypeLabel)]);

        await fx.Sut.GetBulkLabelsAsync(new LabelRequest
        {
            BookDate = new DateTime(2026, 11, 4),
            BulkJobIds = "5,6",
            SpeedIds = "421",
            SortMode = 3,
            SortDir = 2
        });

        var r = fx.Captured!;
        Assert.Equal(4, r.Mode);
        Assert.Equal(1, r.TemplateId);
        Assert.Equal("421", r.SpeedIds);
        Assert.Equal("5,6", r.BulkJobIds);
        Assert.Null(r.JobIds);
        Assert.Equal(3, r.SortMode);
        Assert.Equal(2, r.SortDir);
    }

    [Fact]
    public async Task RouteRun_JobIds_GoesToMode8WithEverythingTheOperatorPicked()
    {
        // Medical prod 4 Nov, Burbank to Lab: the grid shows 38 DEL legs plus
        // the two Will Call LHP legs. Before #855 Mode 8 got none of the
        // filters and printed only the two LHP legs.
        var fx = NewFixture([(1, TemplateTypeLabel)]);

        await fx.Sut.GetBulkLabelsAsync(new LabelRequest
        {
            BookDate = new DateTime(2026, 11, 4, 15, 30, 0),
            RunName = "  Burbank to Lab ",
            JobIds = "17960, 20849,20858,",
            SpeedIds = "423",
            SortMode = 2
        });

        var r = fx.Captured!;
        Assert.Equal(8, r.Mode);
        Assert.Equal(new DateTime(2026, 11, 4), r.BookDate);
        Assert.Equal("Burbank to Lab", r.RunName);
        Assert.Equal("17960,20849,20858", r.JobIds);
        Assert.Equal("423", r.SpeedIds);
        Assert.Null(r.BulkJobIds);
        Assert.Equal(2, r.SortMode);
        Assert.Equal(1, r.SortDir);
    }

    [Fact]
    public async Task RouteRun_DefaultSort_IsRunOrder()
    {
        var fx = NewFixture([(1, TemplateTypeLabel)]);

        await fx.Sut.GetBulkLabelsAsync(new LabelRequest { BookDate = new DateTime(2026, 11, 4), JobIds = "1" });

        Assert.Equal(1, fx.Captured!.SortMode);
        Assert.Equal(1, fx.Captured.SortDir);
    }

    [Theory]
    [InlineData(null, null)]
    [InlineData("", null)]
    [InlineData(" , ,", null)]
    [InlineData("0,-3,abc", null)]
    [InlineData("12", "12")]
    [InlineData(" 12, 7 ,12,x,0,", "12,7")]
    public void NormalizeIdCsv_KeepsOnlyPositiveIds(string? input, string? expected)
    {
        Assert.Equal(expected, RouteViewerLabelService.NormalizeIdCsv(input));
    }
}
