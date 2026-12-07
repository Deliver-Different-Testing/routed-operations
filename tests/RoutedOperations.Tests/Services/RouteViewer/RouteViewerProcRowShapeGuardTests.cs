using System.Reflection;
using System.Text.RegularExpressions;
using Microsoft.Data.SqlClient;
using RoutedOperations.Core.Application.Services.RouteViewer;

namespace RoutedOperations.Tests.Services.RouteViewer;

/// <summary>
/// Guard for the /jobs/linehaul 500. EF's SqlQueryRaw&lt;T&gt; needs a column for
/// every property of T, and checks it before reading a row, so a proc read
/// straight into the 83-property BulkJobDto fails on every call ("The required
/// column 'AgentType' was not present"). RVW_stpLinehaulJobs,
/// RVW_stpPrintJobChildren and RVW_stpBulkJobSearchData were all read that way
/// and none of them ever returned data. Each now reads into its own row type
/// that matches the proc, then maps to BulkJobDto.
///
/// The first two tests need no database and run in CI. The third compares each
/// row type with the proc's real result set on a local SQL Server and skips
/// unless RO_SQLSERVER_TEST_CONN (NZ) / RO_SQLSERVER_TEST_CONN_US is set.
/// </summary>
public class RouteViewerProcRowShapeGuardTests
{
    private static string RepoRoot()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
            if (File.Exists(Path.Combine(dir.FullName, "RoutedOperations.sln")))
            {
                return dir.FullName;
            }

        throw new InvalidOperationException("RoutedOperations.sln not found above " + AppContext.BaseDirectory);
    }

    [Fact]
    public void No_proc_is_read_straight_into_BulkJobDto()
    {
        // Whole-file match (\s also spans newlines) so a generic split over lines,
        // e.g. "SqlQueryRaw<" then "BulkJobDto>" on the next line, is still caught.
        var pattern = new Regex(@"SqlQuery(Raw)?\s*<\s*(\w+\s*\.\s*)*BulkJobDto\s*>");
        var hits = Directory.EnumerateFiles(Path.Combine(RepoRoot(), "Core"), "*.cs", SearchOption.AllDirectories)
            .SelectMany(f =>
            {
                var text = File.ReadAllText(f);
                return pattern.Matches(text).Select(m =>
                    $"{Path.GetFileName(f)}:{text.AsSpan(0, m.Index).Count('\n') + 1}: {Regex.Replace(m.Value, @"\s+", " ")}");
            })
            .ToList();

        Assert.True(hits.Count == 0,
            "Read the proc into its own row type and map it to BulkJobDto; SqlQueryRaw<BulkJobDto> throws for any proc " +
            "that does not return all 83 columns:\n" + string.Join("\n", hits));
    }

    // The proc column lists as of dbmigrationsv2 74bea3d (identical on local NZ/US,
    // Urgent and Medical staging and prod, 2026-12-01). A row property with no
    // matching column makes the read throw, so these must change with the proc.
    public static TheoryData<string, string[]> PinnedShapes => new()
    {
        { "RawLinehaulJobRow", [
            "ClientID", "ClientCode", "ClientName", "JobNumber", "Barcode", "DeliveryDate", "ReadyTime", "CompanyName",
            "ToAddress", "ToSuburb", "Destination", "CourierID", "FromAddress", "FromSuburb", "ContactName", "Amount",
            "Speed", "Size", "Items", "ClientRefa", "ClientRefb", "OurRef", "Ok_To_Leave", "Location", "Notes", "Email",
            "Mobile", "fromLat", "fromLng", "toLat", "toLng", "JobStatus", "RunOrder", "JobID", "PODName", "PODTime",
            "CourierName", "CourierPhone", "CourierCode", "BulkJobID", "FromCity", "ToCity", "FromPostCode", "ToPostCode",
            "SpeedID", "Return", "ClientIntel", "TrackingLink", "TransitScanned", "AgentID", "AgentName", "IsNpAgent",
            "OriginAddress", "ScanHistory"
            ]
        },
        { "RawPrintJobChildRow", [
            "ClientID", "ClientCode", "JobNumber", "DeliveryDate", "ReadyTime", "CompanyName", "ContactName", "ToAddress",
            "ToSuburb", "JobID", "BulkJobID", "Items", "BookTime", "ClientRefa", "ClientRefb", "Multibox", "Email",
            "Mobile", "Notes", "Speed", "SpeedID", "OurRef", "ItemID"
            ]
        },
        { "RawJobSearchRow", ["JobNumber", "RunName", "RunID", "CourierID", "ToAddress"] }
    };

    private static Type RowType(string name) =>
        typeof(RouteViewerJobService).GetNestedType(name, BindingFlags.NonPublic)
        ?? throw new InvalidOperationException($"{name} is not a nested type of RouteViewerJobService");

    [Theory]
    [MemberData(nameof(PinnedShapes))]
    public void Row_type_matches_the_pinned_proc_columns(string rowType, string[] columns)
    {
        var props = RowType(rowType).GetProperties().Select(p => p.Name).ToArray();
        Assert.Equal(columns.Order(StringComparer.OrdinalIgnoreCase), props.Order(StringComparer.OrdinalIgnoreCase),
            StringComparer.OrdinalIgnoreCase);
    }

    private static readonly (string RowType, string Exec)[] LiveProcList =
    [
        ("RawLinehaulJobRow", "EXEC dbo.RVW_stpLinehaulJobs 0, N'x', '20261201'"),
        ("RawPrintJobChildRow", "EXEC dbo.RVW_stpPrintJobChildren @BulkJobID = 0, @RunDate = '20261201'"),
        ("RawJobSearchRow", "EXEC dbo.RVW_stpBulkJobSearchData @RunDate = '20261201'")
    ];

    // Each proc against both local tenant DBs (NZ and US), as RouteViewerProcShapeSqlServerTests does.
    public static TheoryData<string, string, string> LiveProcs()
    {
        var data = new TheoryData<string, string, string>();
        foreach (var env in new[] { "RO_SQLSERVER_TEST_CONN", "RO_SQLSERVER_TEST_CONN_US" })
            foreach (var (rowType, exec) in LiveProcList)
                data.Add(env, rowType, exec);
        return data;
    }

    // SQL Server base type -> the CLR type the row property must have (EF reads with the
    // matching DbDataReader getter, so e.g. a smallint column into an int property throws).
    private static readonly Dictionary<string, Type> SqlToClr = new(StringComparer.OrdinalIgnoreCase)
    {
        ["int"] = typeof(int), ["smallint"] = typeof(short), ["tinyint"] = typeof(byte), ["bigint"] = typeof(long),
        ["bit"] = typeof(bool), ["float"] = typeof(double), ["real"] = typeof(float),
        ["money"] = typeof(decimal), ["smallmoney"] = typeof(decimal), ["decimal"] = typeof(decimal), ["numeric"] = typeof(decimal),
        ["datetime"] = typeof(DateTime), ["datetime2"] = typeof(DateTime), ["smalldatetime"] = typeof(DateTime), ["date"] = typeof(DateTime),
        ["varchar"] = typeof(string), ["nvarchar"] = typeof(string), ["char"] = typeof(string), ["nchar"] = typeof(string),
        ["uniqueidentifier"] = typeof(Guid)
    };

    /// <summary>Opt-in: every row property must be a column of the proc's real result
    /// set with a matching type, read with sys.dm_exec_describe_first_result_set (the
    /// proc is not run). A nullable column needs a nullable value-type property.</summary>
    [Theory]
    [MemberData(nameof(LiveProcs))]
    public async Task Row_type_matches_the_local_proc_result_set(string envVar, string rowType, string exec)
    {
        var conn = Environment.GetEnvironmentVariable(envVar);
        if (string.IsNullOrWhiteSpace(conn))
        {
            Assert.Skip($"{envVar} is not set; this test needs a local SQL Server.");
        }

        await using var c = new SqlConnection(conn);
        await c.OpenAsync(TestContext.Current.CancellationToken);
        await using (var srv = new SqlCommand("SELECT @@SERVERNAME", c))
        {
            var server = (string)(await srv.ExecuteScalarAsync(TestContext.Current.CancellationToken))!;
            Assert.True(server.EndsWith(@"\MSSQL", StringComparison.OrdinalIgnoreCase),
                $"Refusing to run: {server} is not the local \\MSSQL instance.");
        }

        await using var cmd = new SqlCommand(
            "SELECT name, system_type_name, is_nullable FROM sys.dm_exec_describe_first_result_set(@q, NULL, 0) " +
            "WHERE name IS NOT NULL", c);
        cmd.Parameters.AddWithValue("@q", exec);
        var columns = new Dictionary<string, (string SqlType, bool Nullable)>(StringComparer.OrdinalIgnoreCase);
        await using (var rd = await cmd.ExecuteReaderAsync(TestContext.Current.CancellationToken))
            while (await rd.ReadAsync(TestContext.Current.CancellationToken))
                columns.TryAdd(rd.GetString(0), (rd.GetString(1), !rd.IsDBNull(2) && rd.GetBoolean(2)));

        Assert.NotEmpty(columns);
        var problems = new List<string>();
        foreach (var p in RowType(rowType).GetProperties())
        {
            if (!columns.TryGetValue(p.Name, out var col)) { problems.Add($"{p.Name}: not returned by the proc"); continue; }
            var baseType = col.SqlType.Split('(')[0].Trim();
            if (!SqlToClr.TryGetValue(baseType, out var expected)) { problems.Add($"{p.Name}: no CLR mapping for SQL type {col.SqlType}"); continue; }
            var underlying = Nullable.GetUnderlyingType(p.PropertyType);
            var actual = underlying ?? p.PropertyType;
            if (actual != expected)
            {
                problems.Add($"{p.Name}: proc returns {col.SqlType}, property is {actual.Name}{(underlying != null ? "?" : "")}, expected {expected.Name}");
            }
            else if (col.Nullable && p.PropertyType.IsValueType && underlying == null)
            {
                problems.Add($"{p.Name}: proc column {col.SqlType} is nullable, property {p.PropertyType.Name} is not");
            }
        }
        Assert.True(problems.Count == 0, $"{rowType} does not match the proc on {envVar}:\n{string.Join("\n", problems)}");
    }
}
