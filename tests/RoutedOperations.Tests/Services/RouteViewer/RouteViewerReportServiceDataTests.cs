using System.Data;
using System.Data.Common;
using ClosedXML.Excel;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.RouteViewer;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Tests.Services.RouteViewer;

/// <summary>
/// The report methods talk to SQL Server through a raw DbConnection, which
/// neither InMemory nor Sqlite can serve (stored-procedure command type, T-SQL
/// CONVERT/ISNULL). A scripted fake connection hands back a canned DataTable
/// and records the command, so these tests cover what the service itself owns:
/// parameter binding, NP scoping, CSV escaping/typing and xlsx rendering.
/// </summary>
public class RouteViewerReportServiceDataTests
{
    private sealed class FakeConnection(DataTable result) : DbConnection
    {
        public FakeCommand? Last;
        private ConnectionState _state = ConnectionState.Closed;
        public override string ConnectionString { get; set; } = "";
        public override string Database => "fake";
        public override string DataSource => "fake";
        public override string ServerVersion => "1";
        public override ConnectionState State => _state;
        public override void ChangeDatabase(string databaseName) { }
        public override void Close() => _state = ConnectionState.Closed;
        public override void Open() => _state = ConnectionState.Open;
        protected override DbTransaction BeginDbTransaction(IsolationLevel isolationLevel) => throw new NotSupportedException();
        protected override DbCommand CreateDbCommand() => Last = new FakeCommand(this, result);
    }

    private sealed class FakeCommand(DbConnection conn, DataTable result) : DbCommand
    {
        private readonly SqliteCommand _paramHolder = new();
        public override string CommandText { get; set; } = "";
        public override int CommandTimeout { get; set; }
        public override CommandType CommandType { get; set; }
        public override bool DesignTimeVisible { get; set; }
        public override UpdateRowSource UpdatedRowSource { get; set; }
        protected override DbConnection? DbConnection { get; set; } = conn;
        protected override DbParameterCollection DbParameterCollection => _paramHolder.Parameters;
        protected override DbTransaction? DbTransaction { get; set; }
        public override void Cancel() { }
        public override int ExecuteNonQuery() => 0;
        public override object? ExecuteScalar() => null;
        public override void Prepare() { }
        protected override DbParameter CreateDbParameter() => new SqliteParameter();
        protected override DbDataReader ExecuteDbDataReader(CommandBehavior behavior) => result.CreateDataReader();
        public object? Param(string name) => ((SqliteParameter)_paramHolder.Parameters[name]).Value;
        public bool HasParam(string name) => _paramHolder.Parameters.Contains(name);
    }

    private static (RouteViewerReportService Svc, FakeConnection Conn) NewSvc(NpScope scope, DataTable result)
    {
        var conn = new FakeConnection(result);
        var opts = new DbContextOptionsBuilder<DespatchContext>().UseSqlite(conn).Options;
        var factory = Substitute.For<IDbContextFactory<DynamicDespatchDbContext>>();
        factory.CreateDbContext().Returns(_ => new DynamicDespatchDbContext(opts));
        var resolver = Substitute.For<INpScopeResolver>();
        resolver.ResolveAsync().Returns(scope);
        return (new RouteViewerReportService(factory, resolver, NullLogger<RouteViewerReportService>.Instance), conn);
    }

    private static readonly NpScope Admin = new(true, null);

    // ---- RunReportAsync ----

    [Fact]
    public async Task RunReport_without_clientids_sp_omits_the_clientids_parameter()
    {
        var (svc, conn) = NewSvc(Admin, new DataTable());
        await svc.GetRunAllocationCsvAsync(new ReportRequest { RunDate = new DateTime(2026, 3, 4), Regions = "1,2", Speeds = "7" });

        var cmd = conn.Last!;
        Assert.Equal(CommandType.StoredProcedure, cmd.CommandType);
        Assert.Equal("dbo.RVW_stpRunAllocationReport", cmd.CommandText);
        Assert.False(cmd.HasParam("@ClientIDs"));
        Assert.Equal(new DateTime(2026, 3, 4), cmd.Param("@RunDate"));
        Assert.Equal("1,2", cmd.Param("@Regions"));
        Assert.Equal("7", cmd.Param("@Speeds"));
        Assert.Equal(DBNull.Value, cmd.Param("@NpAgentId"));
    }

    [Theory]
    [InlineData("missing-scan", "dbo.RVW_stpMissingScanReport")]
    [InlineData("missing-run-scan", "dbo.RVW_stpMissingRunScanReport")]
    [InlineData("missing-transit-scan", "dbo.RVW_stpMissingTransitScanReport")]
    public async Task RunReport_client_scoped_sps_pass_clientids_and_null_filters_as_dbnull(string which, string sp)
    {
        var (svc, conn) = NewSvc(Admin, new DataTable());
        var req = new ReportRequest { RunDate = DateTime.Today };
        _ = which switch
        {
            "missing-scan" => await svc.GetMissingScanCsvAsync(req),
            "missing-run-scan" => await svc.GetMissingRunScanCsvAsync(req),
            _ => await svc.GetMissingTransitScanCsvAsync(req),
        };

        var cmd = conn.Last!;
        Assert.Equal(sp, cmd.CommandText);
        Assert.Equal(DBNull.Value, cmd.Param("@ClientIDs"));
        Assert.Equal(DBNull.Value, cmd.Param("@Regions"));
        Assert.Equal(DBNull.Value, cmd.Param("@Speeds"));
    }

    [Fact]
    public async Task RunReport_defaults_run_date_to_today_and_passes_client_ids()
    {
        var (svc, conn) = NewSvc(Admin, new DataTable());
        await svc.GetMissingScanCsvAsync(new ReportRequest { ClientIds = "5,6" });

        Assert.Equal(DateTime.Today, conn.Last!.Param("@RunDate"));
        Assert.Equal("5,6", conn.Last.Param("@ClientIDs"));
    }

    [Fact]
    public async Task RunReport_partner_with_agent_id_is_scoped_by_that_agent()
    {
        var (svc, conn) = NewSvc(new NpScope(false, 42), new DataTable());
        await svc.GetRunAllocationCsvAsync(new ReportRequest { RunDate = DateTime.Today });

        Assert.Equal(42, conn.Last!.Param("@NpAgentId"));
    }

    [Fact]
    public async Task RunReport_partner_without_agent_id_never_reaches_the_database()
    {
        var (svc, conn) = NewSvc(new NpScope(false, null), new DataTable());
        var bytes = await svc.GetMissingScanCsvAsync(new ReportRequest { RunDate = DateTime.Today });

        Assert.Empty(bytes);
        Assert.Null(conn.Last);
    }

    [Fact]
    public async Task RunReport_streams_header_then_rows_with_invariant_types_and_csv_escaping()
    {
        var t = new DataTable();
        t.Columns.Add("Run, Name", typeof(string));
        t.Columns.Add("When", typeof(DateTime));
        t.Columns.Add("Amount", typeof(decimal));
        t.Columns.Add("Ratio", typeof(double));
        t.Columns.Add("Wt", typeof(float));
        t.Columns.Add("Qty", typeof(int));
        t.Columns.Add("Notes", typeof(string));
        t.Rows.Add("A \"big\" run", new DateTime(2026, 1, 2, 3, 4, 5), 12.5m, 0.25d, 1.5f, 3, "line1\nline2");
        t.Rows.Add("plain", DBNull.Value, DBNull.Value, DBNull.Value, DBNull.Value, DBNull.Value, DBNull.Value);

        var (svc, _) = NewSvc(Admin, t);
        var csv = System.Text.Encoding.UTF8.GetString(
            await svc.GetRunAllocationCsvAsync(new ReportRequest { RunDate = DateTime.Today }));

        Assert.Equal(
            "\"Run, Name\",When,Amount,Ratio,Wt,Qty,Notes\n" +
            "\"A \"\"big\"\" run\",2026-01-02 03:04:05,12.5,0.25,1.5,3,\"line1\nline2\"\n" +
            "plain,,,,,,\n",
            csv);
    }

    [Fact]
    public async Task RunReport_empty_result_set_still_returns_the_header_line()
    {
        var t = new DataTable();
        t.Columns.Add("A");
        t.Columns.Add("B");
        var (svc, _) = NewSvc(Admin, t);

        var csv = System.Text.Encoding.UTF8.GetString(
            await svc.GetRunAllocationCsvAsync(new ReportRequest { RunDate = DateTime.Today }));

        Assert.Equal("A,B\n", csv);
    }

    // ---- StreamReaderToCsvAsync (via Linehaul) ----

    [Fact]
    public async Task Linehaul_binds_exclusions_and_whitelists_speed_ids_into_the_sql()
    {
        var t = new DataTable();
        t.Columns.Add("JobNumber", typeof(string));
        t.Rows.Add("J1");
        var (svc, conn) = NewSvc(Admin, t);

        var csv = System.Text.Encoding.UTF8.GetString(await svc.GetLinehaulCsvAsync(new ReportRequest
        {
            LinehaulSpeedIds = "1, 2;DROP,3",
            ExcludeClientName = "Acme",
            ExcludeFromSuburb = "Penrose",
        }));

        var cmd = conn.Last!;
        Assert.Equal(CommandType.Text, cmd.CommandType);
        Assert.Contains("IN (1,2,3)", cmd.CommandText);
        Assert.DoesNotContain("DROP", cmd.CommandText);
        Assert.Equal("Acme", cmd.Param("@ExcludeClient"));
        Assert.Equal("Penrose", cmd.Param("@ExcludeSuburb"));
        Assert.Equal("JobNumber\nJ1\n", csv);
    }

    [Fact]
    public async Task Linehaul_csv_renders_typed_cells_invariantly_escapes_and_blanks_nulls()
    {
        var t = new DataTable();
        t.Columns.Add("Client, Name", typeof(string));
        t.Columns.Add("BookDate", typeof(DateTime));
        t.Columns.Add("Weight", typeof(decimal));
        t.Columns.Add("Ratio", typeof(double));
        t.Columns.Add("Wt", typeof(float));
        t.Columns.Add("Qty", typeof(int));
        t.Columns.Add("Notes", typeof(string));
        t.Rows.Add("Say \"hi\"", new DateTime(2026, 1, 2, 3, 4, 5), 12.5m, 0.25d, 1.5f, 3, "a\r\nb");
        t.Rows.Add("plain", DBNull.Value, DBNull.Value, DBNull.Value, DBNull.Value, DBNull.Value, DBNull.Value);
        var (svc, _) = NewSvc(Admin, t);

        var csv = System.Text.Encoding.UTF8.GetString(await svc.GetLinehaulCsvAsync(new ReportRequest()));

        Assert.Equal(
            "\"Client, Name\",BookDate,Weight,Ratio,Wt,Qty,Notes" + "\n" +
            "\"Say \"\"hi\"\"\",2026-01-02 03:04:05,12.5,0.25,1.5,3,\"a\r\nb\"" + "\n" +
            "plain,,,,,,\n",
            csv);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("   ")]
    [InlineData("abc-def")]
    public async Task Linehaul_falls_back_to_the_nz_speed_set_and_default_exclusions(string? speeds)
    {
        var (svc, conn) = NewSvc(Admin, new DataTable());
        await svc.GetLinehaulCsvAsync(new ReportRequest { LinehaulSpeedIds = speeds });

        Assert.Contains("IN (53,79,94", conn.Last!.CommandText);
        Assert.Equal("HelloFresh", conn.Last.Param("@ExcludeClient"));
        Assert.Equal("Otahuhu", conn.Last.Param("@ExcludeSuburb"));
    }

    // ---- GetWoopRunNumberXlsxAsync ----

    private static DataTable WoopTable()
    {
        var t = new DataTable();
        var types = new[]
        {
            typeof(string), typeof(string), typeof(int), typeof(string), typeof(string), typeof(decimal),
            typeof(string), typeof(string), typeof(string), typeof(string), typeof(string), typeof(string),
            typeof(string), typeof(string), typeof(string), typeof(string), typeof(int), typeof(string), typeof(string),
        };
        for (var i = 0; i < types.Length; i++) t.Columns.Add("c" + i, types[i]);
        return t;
    }

    private static XLWorkbook Open(byte[] bytes) => new(new MemoryStream(bytes));

    [Fact]
    public async Task Woop_partner_gets_nothing_even_with_an_agent_id()
    {
        var (svc, conn) = NewSvc(new NpScope(false, 42), WoopTable());
        Assert.Empty(await svc.GetWoopRunNumberXlsxAsync(new ReportRequest()));
        Assert.Null(conn.Last);
    }

    [Fact]
    public async Task Woop_binds_the_inclusive_date_window_and_requested_group()
    {
        var (svc, conn) = NewSvc(Admin, WoopTable());
        await svc.GetWoopRunNumberXlsxAsync(new ReportRequest
        {
            FromDate = new DateTime(2026, 5, 1, 13, 30, 0),
            ToDate = new DateTime(2026, 5, 9, 8, 0, 0),
            GroupId = 77,
        });

        var cmd = conn.Last!;
        Assert.Equal(new DateTime(2026, 5, 1), cmd.Param("@FromDate"));
        Assert.Equal(new DateTime(2026, 5, 9), cmd.Param("@ToDate"));
        Assert.Equal(77, cmd.Param("@GroupID"));
        Assert.Equal(90, cmd.CommandTimeout);
    }

    [Fact]
    public async Task Woop_defaults_to_today_and_the_legacy_nz_group()
    {
        var (svc, conn) = NewSvc(Admin, WoopTable());
        await svc.GetWoopRunNumberXlsxAsync(new ReportRequest());

        Assert.Equal(DateTime.Today, conn.Last!.Param("@FromDate"));
        Assert.Equal(DateTime.Today, conn.Last.Param("@ToDate"));
        Assert.Equal(16867, conn.Last.Param("@GroupID"));
    }

    [Fact]
    public async Task Woop_to_date_defaults_to_from_date_when_omitted()
    {
        var (svc, conn) = NewSvc(Admin, WoopTable());
        await svc.GetWoopRunNumberXlsxAsync(new ReportRequest { FromDate = new DateTime(2026, 2, 3, 9, 0, 0) });

        Assert.Equal(new DateTime(2026, 2, 3), conn.Last!.Param("@ToDate"));
    }

    [Fact]
    public async Task Woop_workbook_has_styled_header_and_typed_cells_and_skips_nulls()
    {
        var t = WoopTable();
        t.Rows.Add("J1", "CR1", 16867, "Run A", "BOX1", 12.5m, "01/02/2026", "UT", "A", "Co", "1 St", "Auckland",
            "1010", "021", "Reg", "Leave", 55, "Bob", "REF");
        t.Rows.Add("J2", DBNull.Value, 16867, "Run B", DBNull.Value, DBNull.Value, "02/02/2026", "UT", "A", "Co2",
            "2 St", "Auckland", "1011", "022", "Reg", DBNull.Value, 56, DBNull.Value, DBNull.Value);

        var (svc, _) = NewSvc(Admin, t);
        using var wb = Open(await svc.GetWoopRunNumberXlsxAsync(new ReportRequest()));
        var ws = wb.Worksheet("Woop Run Numbers");

        Assert.Equal("JobNumber", ws.Cell(1, 1).GetString());
        Assert.Equal("OurRef", ws.Cell(1, 19).GetString());
        Assert.Equal("", ws.Cell(1, 20).GetString());
        Assert.True(ws.Cell(1, 1).Style.Font.Bold);
        Assert.Equal(XLColor.Yellow, ws.Cell(1, 5).Style.Fill.BackgroundColor);

        Assert.Equal("J1", ws.Cell(2, 1).GetString());
        Assert.Equal(16867, ws.Cell(2, 3).GetDouble());
        Assert.Equal(12.5, ws.Cell(2, 6).GetDouble());
        Assert.Equal(XLDataType.Number, ws.Cell(2, 6).DataType);
        Assert.Equal(55, ws.Cell(2, 17).GetDouble());

        Assert.Equal("J2", ws.Cell(3, 1).GetString());
        Assert.True(ws.Cell(3, 2).IsEmpty());
        Assert.True(ws.Cell(3, 6).IsEmpty());
        Assert.Equal("Run B", ws.Cell(3, 4).GetString());
        Assert.Null(ws.Cell(4, 1).Value.IsBlank ? null : "x");
    }

    [Fact]
    public async Task Woop_renders_each_clr_type_into_the_matching_cell_type()
    {
        var t = new DataTable();
        t.Columns.Add("dt", typeof(DateTime));
        t.Columns.Add("dbl", typeof(double));
        t.Columns.Add("flt", typeof(float));
        t.Columns.Add("lng", typeof(long));
        t.Columns.Add("sht", typeof(short));
        t.Columns.Add("guid", typeof(Guid));
        var g = Guid.NewGuid();
        t.Rows.Add(new DateTime(2026, 6, 7, 8, 9, 10), 2.5d, 1.5f, 9_000_000_000L, (short)4, g);

        var (svc, _) = NewSvc(Admin, t);
        using var wb = Open(await svc.GetWoopRunNumberXlsxAsync(new ReportRequest()));
        var ws = wb.Worksheet(1);

        Assert.Equal(XLDataType.DateTime, ws.Cell(2, 1).DataType);
        Assert.Equal(new DateTime(2026, 6, 7, 8, 9, 10), ws.Cell(2, 1).GetDateTime());
        Assert.Equal(2.5, ws.Cell(2, 2).GetDouble());
        Assert.Equal(1.5, ws.Cell(2, 3).GetDouble());
        Assert.Equal(9_000_000_000d, ws.Cell(2, 4).GetDouble());
        Assert.Equal(4, ws.Cell(2, 5).GetDouble());
        Assert.Equal(g.ToString(), ws.Cell(2, 6).GetString());
    }
}
