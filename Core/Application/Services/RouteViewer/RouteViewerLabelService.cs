// Route Viewer label-render service.
//
// 2026-09-18: rewired off the legacy /Home/Labels/* HTTP proxy to a
// direct IAlertLabelService integration. RoutedOperations now owns
// label rendering the same way the legacy RunViewer does, via the
// DeliverDifferent.AlertLabel.Data NuGet package (GitLab project 809).
// The proxy pattern was a P14-interim stopgap; kicking it removes the
// "legacy has to be running for RoutedOps to print" landmine and lets
// George's Medical-Prod Print Run / Print Job Report flows work
// against the local backend once the operator hits the button. Body
// ported from RunViwer_Claude/RunViewer/Services/LabelService.cs.
//
// SendPodEmailAsync + GetLineHaulManifestCsvAsync are still proxy
// methods against the legacy backend - they call legacy /Home/SendPOD
// and /Home/Labels/LineHaulManifest respectively. Neither is part of
// the AlertLabel package (SendPOD wraps SES + email composition;
// LineHaulManifest is a Dapper-driven CSV). Porting each cleanly is
// a separate scope; leaving them as proxy keeps the operator-visible
// paths working when env var RunViewerLabelProxyUrl is set. Label PDF
// endpoints no longer need that env var.

using DeliverDifferent.AlertLabel.Data.Models;
using DeliverDifferent.AlertLabel.Data.Services;
using System.Net.Http.Headers;
using System.Text;
using Dapper;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Core.Application.Services.RouteViewer;

public class RouteViewerLabelService(
    IDbContextFactory<DynamicDespatchDbContext> contextFactory,
    IAlertLabelService alertLabelService,
    ILabelTemplateResolver labelTemplateResolver,
    INpScopeResolver npScopeResolver,
    INpScopeGuard npScopeGuard,
    HttpClient httpClient,
    ILogger<RouteViewerLabelService> logger) : BaseService(contextFactory)
{
    private static string? ProxyBase => Environment.GetEnvironmentVariable("RunViewerLabelProxyUrl");
    private static string? ProxyToken => Environment.GetEnvironmentVariable("RunViewerLabelProxyToken");

    // The label package opens its own SqlConnection, so it needs the tenant
    // connection string. Non-relational providers (the EF InMemory store the
    // unit tests use) have none and GetConnectionString() throws there, so an
    // empty string is handed over instead. In the app the provider is always
    // SQL Server and this is exactly GetConnectionString().
    private string TenantConnectionString =>
        Context.Database.IsRelational() ? Context.Database.GetConnectionString()! : string.Empty;

    // ─────────────────────────────────────────────────────────────────
    // Label PDF endpoints (Mode 7, 2, 4/8, 5, 6). AlertLabel-backed.
    // ─────────────────────────────────────────────────────────────────

    // UC #871: single and LHP prints use Mode 7, one page per parent item
    // with QR = the item barcode (<parent>-n), the only labels the driver app
    // accepts. Mode 1 printed the bare parent number with no item number.
    // Mode 9 is not used: routed legs are relationship type 20 with ParentID
    // = the real parent, Mode 9 treats a type 20 job as its own parent, and
    // legs have no items, so it would print the leg number. The label date
    // comes from the parent.
    private const int SingleJobLabelMode = 7;

    public async Task<byte[]> GetSingleJobLabelAsync(int jobId)
    {
        await npScopeGuard.EnsureTucJobInScopeAsync(jobId);
        await EnsureParentLinkIsSafeAsync(jobId);
        var templateId = await GetTemplateIdForJobAsync(jobId);
        return await alertLabelService.GeneratePdfAsync(new AlertLabelRequest
        {
            ConnectionString = TenantConnectionString,
            TemplateId       = templateId,
            JobId            = jobId,
            Mode             = SingleJobLabelMode
        });
    }

    // LHP jobs live in tblJob with no tblBulkJob row. Use the client's own
    // label template when it has one, else the default bulk template so the
    // single-click PDF matches the page produced by the bulk-form run print.
    // Legacy: LabelService.GetLhpLabel.
    public async Task<byte[]> GetLhpJobLabelAsync(int jobId)
    {
        await npScopeGuard.EnsureTucJobInScopeAsync(jobId);
        await EnsureParentLinkIsSafeAsync(jobId);
        var templateId = await GetClientTemplateIdForJobAsync(jobId)
            ?? await GetDefaultBulkTemplateIdAsync();
        return await alertLabelService.GeneratePdfAsync(new AlertLabelRequest
        {
            ConnectionString = TenantConnectionString,
            TemplateId       = templateId,
            JobId            = jobId,
            Mode             = SingleJobLabelMode
        });
    }

    public async Task<byte[]> GetSingleBulkLabelAsync(int bulkJobId)
    {
        await npScopeGuard.EnsureBulkJobInScopeAsync(bulkJobId);
        var templateId = await GetTemplateIdForBulkJobAsync(bulkJobId);
        return await alertLabelService.GeneratePdfAsync(new AlertLabelRequest
        {
            ConnectionString = TenantConnectionString,
            TemplateId       = templateId,
            JobId            = bulkJobId,
            Mode             = 2
        });
    }

    public async Task<byte[]> GetBulkLabelsAsync(LabelRequest request)
    {
        await EnsureBulkLabelFlowSupportedForNpAsync();
        var templateId = await GetDefaultBulkTemplateIdAsync();
        var trimmedRun = request.RunName?.Trim();

        // Routed run -> Mode 8, otherwise Mode 4 (bulk-form run). Route Viewer
        // sends JobIds only for routed runs (the grid's tucJob ids), so their
        // presence settles it without the dbo.Routes lookup. Without JobIds a
        // run name found in dbo.Routes still selects Mode 8, which then
        // searches by route and leg number (the pre-#855 behaviour).
        var routed = NormalizeIdCsv(request.JobIds) is not null
            || (!string.IsNullOrEmpty(trimmedRun) && await IsRoutedRunAsync(trimmedRun));

        return await alertLabelService.GeneratePdfAsync(
            BuildBulkRunRequest(request, templateId, TenantConnectionString, routed));
    }

    /// <summary>Builds the label-package request for a Print Run: Mode 8 for
    /// a routed run, Mode 4 for a bulk-form run. Both carry the operator's
    /// Speed filter, the jobs on screen and the sort pick (ticket #855: all
    /// three were dropped on the routed path, and Speed plus jobs on the bulk
    /// path).</summary>
    public static AlertLabelRequest BuildBulkRunRequest(
        LabelRequest request, int templateId, string connectionString, bool routed)
    {
        var trimmedRun = request.RunName?.Trim();
        var bookDate   = request.BookDate ?? DateTime.Today;

        if (routed)
        {
            return new AlertLabelRequest
            {
                ConnectionString = connectionString,
                TemplateId       = templateId,
                Mode             = 8,
                BookDate         = bookDate.Date,
                ClientIds        = NullIfBlank(request.ClientIds),
                CourierIds       = NullIfBlank(request.CourierIds),
                RegionIds        = NullIfBlank(request.RegionIds),
                RunName          = trimmedRun,
                JobIds           = NormalizeIdCsv(request.JobIds),
                BulkJobIds       = NormalizeIdCsv(request.BulkJobIds),
                SpeedIds         = NormalizeIdCsv(request.SpeedIds),
                SortMode         = request.SortMode ?? 1,
                SortDir          = request.SortDir  ?? 1
            };
        }

        return new AlertLabelRequest
        {
            ConnectionString = connectionString,
            TemplateId       = templateId,
            Mode             = 4,
            BookDate         = bookDate,
            ClientIds        = request.ClientIds,
            CourierIds       = request.CourierIds,
            RegionIds        = request.RegionIds,
            RunName          = trimmedRun,
            BulkJobIds       = NormalizeIdCsv(request.BulkJobIds),
            SpeedIds         = NormalizeIdCsv(request.SpeedIds),
            SortMode         = request.SortMode ?? 1,
            SortDir          = request.SortDir  ?? 1
        };
    }

    /// <summary>Keeps only positive integer ids from a CSV, so the label
    /// package's CAST(value AS INT) never sees a blank or junk token. Null
    /// when nothing usable is left.</summary>
    public static string? NormalizeIdCsv(string? csv)
    {
        if (string.IsNullOrWhiteSpace(csv))
        {
            return null;
        }

        var ids = csv.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(t => int.TryParse(t, out var n) ? n : 0)
            .Where(n => n > 0)
            .Distinct()
            .ToList();
        return ids.Count == 0 ? null : string.Join(',', ids);
    }

    public async Task<byte[]> GetBulkLabelsBySpeedAsync(LabelRequest request)
    {
        await EnsureBulkLabelFlowSupportedForNpAsync();
        var templateId = await GetDefaultBulkTemplateIdAsync();
        return await alertLabelService.GeneratePdfAsync(new AlertLabelRequest
        {
            ConnectionString = TenantConnectionString,
            TemplateId       = templateId,
            Mode             = 5,
            BookDate         = request.BookDate ?? DateTime.Today,
            ClientIds        = request.ClientIds,
            SpeedIds         = request.SpeedIds,
            RegionIds        = request.RegionIds,
            BulkJobIds       = request.BulkJobIds,
            SortMode         = request.SortMode ?? 1,
            SortDir          = request.SortDir  ?? 1
        });
    }

    public async Task<byte[]> GetLineHaulLabelsAsync(LabelRequest request)
    {
        // Was missing: the two sibling bulk flows above both open with this
        // guard, and the controller doc comment already claimed "NP blocked".
        await EnsureBulkLabelFlowSupportedForNpAsync();
        var templateId = await GetDefaultBulkTemplateIdAsync();
        return await alertLabelService.GeneratePdfAsync(new AlertLabelRequest
        {
            ConnectionString = TenantConnectionString,
            TemplateId       = templateId,
            Mode             = 6,
            RunDate          = request.BookDate ?? DateTime.Today,
            RunName          = request.RunName?.Trim(),
            ToDepotId        = request.DepotId,
            ClientIds        = request.ClientIds,
            SpeedIds         = request.SpeedIds
        });
    }

    // ─────────────────────────────────────────────────────────────────
    // Still-proxied endpoints (not part of the AlertLabel package).
    // ─────────────────────────────────────────────────────────────────

    public async Task<string> GetLineHaulManifestCsvAsync(LabelRequest request)
    {
        // Tenant-wide CSV proxied straight to legacy with no row filter of
        // any kind, so an NP must not reach it. Same guard as the bulk
        // label flows below.
        await EnsureBulkLabelFlowSupportedForNpAsync();
        var bytes = await ProxyGetBytesAsync(BuildManifestQuery(request), "linehaul-manifest",
            new MediaTypeWithQualityHeaderValue("text/csv"));
        return Encoding.UTF8.GetString(bytes);
    }

    /// <summary>Proxy the legacy `/Home/SendPOD?bulkJobId=&toEmail=`
    /// endpoint so operators can email a POD photo from the Route
    /// Viewer Detail pane. Legacy owns the SES/SMTP transport +
    /// attachment composition; porting that stack sits in a separate
    /// workstream. Env var `RunViewerLabelProxyUrl` still gates this
    /// method (labels no longer need it as of 2026-09-18).</summary>
    public async Task<bool> SendPodEmailAsync(int bulkJobId, string toEmail)
    {
        var baseUrl = ProxyBase;
        if (string.IsNullOrWhiteSpace(baseUrl))
        {
            throw new InvalidOperationException(
                "Route Viewer SendPOD requires env var `RunViewerLabelProxyUrl`. Set it to the deployed " +
                "legacy RunViewer base URL. (Label PDF endpoints no longer proxy - only SendPOD + " +
                "LineHaulManifest CSV still depend on legacy.)");
        }
        var qs = $"bulkJobId={bulkJobId}&toEmail={Uri.EscapeDataString(toEmail)}";
        var url = baseUrl.TrimEnd('/') + "/Home/SendPOD?" + qs;
        using var req = new HttpRequestMessage(HttpMethod.Get, url);
        AddAuth(req);
        logger.LogInformation("SendPOD proxy -> {Url}", url);
        var resp = await httpClient.SendAsync(req);
        if (!resp.IsSuccessStatusCode)
        {
            var body = await resp.Content.ReadAsStringAsync();
            logger.LogWarning("SendPOD proxy returned {Status}: {Body}", (int)resp.StatusCode, body);
        }
        return resp.IsSuccessStatusCode;
    }

    // ─────────────────────────────────────────────────────────────────
    // Routed-run detection. A routed run is one whose name exists in
    // dbo.Routes.Name (synthetic-route system joining tucJob.RouteId ->
    // Routes.RouteId). dbo.Routes may not exist on older tenants; in
    // that case we return false so Mode 4 handles all bulk-form prints.
    // ─────────────────────────────────────────────────────────────────
    private async Task<bool> IsRoutedRunAsync(string runName)
    {
        await using var conn = new SqlConnection(TenantConnectionString);
        await conn.OpenAsync();

        const string sql = @"
            IF OBJECT_ID(N'[dbo].[Routes]', N'U') IS NULL
                SELECT 0;
            ELSE
                SELECT CASE WHEN EXISTS (
                    SELECT 1 FROM dbo.Routes
                    WHERE LTRIM(RTRIM(ISNULL([Name], ''))) = LTRIM(RTRIM(@RunName))
                ) THEN 1 ELSE 0 END;";

        return await conn.ExecuteScalarAsync<int>(sql, new { RunName = runName }) == 1;
    }

    private static string? NullIfBlank(string? s) => string.IsNullOrWhiteSpace(s) ? null : s;

    // -----------------------------------------------------------------
    // Parent link guard (UC #1257). Mode 7 prints the items of
    // ISNULL(ParentID, JobID) and only void-checks the printed job, so a
    // job whose parent is void prints that void job's label. Refuse when
    // the parent exists and is void. No parent, ParentID = own id, parent
    // not found and printed job not found all go on to the package as
    // before.
    // -----------------------------------------------------------------
    protected sealed record ParentLink(int? ParentId, bool? ParentVoid);

    // Read through dbo.tblJob (live + archive), the same source the package
    // uses. The view can hold the same JobID twice (live and archive) and
    // carries no source column, so where a live dbo.tucJob row exists it
    // decides, for the printed job's ParentID and for the parent's void
    // flag. ParentVoid is NULL when the parent is not found.
    private const string ParentLinkSql = @"
            DECLARE @ParentId INT =
                CASE WHEN EXISTS (SELECT 1 FROM dbo.tucJob WHERE ucjbID = @JobId)
                     THEN (SELECT TOP 1 ParentID FROM dbo.tucJob WHERE ucjbID = @JobId)
                     ELSE (SELECT TOP 1 ParentID FROM dbo.tblJob WHERE JobID = @JobId)
                END;

            SELECT
                @ParentId AS ParentId,
                CASE WHEN EXISTS (SELECT 1 FROM dbo.tucJob WHERE ucjbID = @ParentId)
                     THEN (SELECT TOP 1 ucjbVoid FROM dbo.tucJob WHERE ucjbID = @ParentId)
                     ELSE (SELECT TOP 1 Void FROM dbo.tblJob WHERE JobID = @ParentId)
                END AS ParentVoid;";

    private async Task EnsureParentLinkIsSafeAsync(int jobId)
    {
        var link = await LoadParentLinkAsync(jobId);
        if (link?.ParentId is not int parentId || parentId == jobId || link.ParentVoid != true)
        {
            return;
        }

        logger.LogWarning(
            "Label print refused for job {JobId}: parent {ParentId} is void (UC #1257)",
            jobId, parentId);
        throw new LabelParentLinkException();
    }

    protected virtual async Task<ParentLink?> LoadParentLinkAsync(int jobId)
    {
        if (IsSqlServer())
        {
            await using var conn = new SqlConnection(TenantConnectionString);
            await conn.OpenAsync();
            return await conn.QueryFirstOrDefaultAsync<ParentLink>(ParentLinkSql, new { JobId = jobId });
        }

        var parentId = await Context.TucJobs
            .Where(j => j.UcjbId == jobId)
            .Select(j => j.ParentId)
            .FirstOrDefaultAsync();
        if (parentId is null)
        {
            return null;
        }

        var parentVoid = await Context.TucJobs
            .Where(j => j.UcjbId == parentId)
            .Select(j => (bool?)j.UcjbVoid)
            .FirstOrDefaultAsync();
        return new ParentLink(parentId, parentVoid);
    }

    // IsRelational() is not enough: the xUnit SQLite provider is relational.
    private bool IsSqlServer() =>
        Context.Database.ProviderName?.Contains("SqlServer", StringComparison.OrdinalIgnoreCase) == true;

    // -----------------------------------------------------------------
    // Template ID lookup. AlertTemplate.TemplateType: 1 = order
    // notification, 2 = label (dbmigrationsv2 AddCustomTemplateTypeField,
    // Configurator TenantCustomTemplatesService).
    //
    // Job chain:  client/speed/default via REP_fncLabelTemplate (job default)
    //             -> first label template -> DefaultBulkLabelId
    //             -> first template of any type
    // Bulk chain: client/speed/default via REP_fncLabelTemplate (bulk default)
    //             -> first label template -> DefaultJobLabelId
    //             -> first template of any type
    //
    // The cross-default and any-type steps log a warning. They exist because
    // a tenant with only one default set should still print (#855: Medical
    // prod has a single label template, so every speed without its own
    // LabelId, Will Call among them, returned 501 on single print). Only a
    // tenant with no AlertTemplate at all gets the 501.
    // -----------------------------------------------------------------
    private const int TemplateTypeLabel = 2;

    private async Task<int> GetTemplateIdForJobAsync(int jobId)
    {
        var job = await Context.TucJobs
            .Where(j => !j.UcjbVoid && j.UcjbId == jobId)
            .Select(j => new { j.UcjbClientId, j.UcjbSpeed })
            .FirstOrDefaultAsync();

        return await GetTemplateIdAsync(job?.UcjbClientId, job?.UcjbSpeed, isBulk: false, job is not null);
    }

    private async Task<int?> GetClientTemplateIdForJobAsync(int jobId)
    {
        var job = await Context.TucJobs
            .Where(j => !j.UcjbVoid && j.UcjbId == jobId)
            .Select(j => new { j.UcjbClientId })
            .FirstOrDefaultAsync();
        if (job?.UcjbClientId is null)
        {
            return null;
        }

        var choice = await labelTemplateResolver.ResolveAsync(job.UcjbClientId, null, isBulk: true);
        return choice?.ClientTemplateId;
    }

    private async Task<int> GetTemplateIdForBulkJobAsync(int bulkJobId)
    {
        var bj = await Context.TblBulkJobs
            .Where(j => !j.Void && j.BulkJobId == bulkJobId)
            .Select(j => new { j.ClientId, j.Speed })
            .FirstOrDefaultAsync();

        return await GetTemplateIdAsync(bj?.ClientId, bj?.Speed, isBulk: true, bj is not null);
    }

    // client -> speed -> tenant default is dbo.REP_fncLabelTemplate; a NULL
    // TemplateId (nothing configured) drops into the fallback chain below.
    private async Task<int> GetTemplateIdAsync(int? clientId, int? speedId, bool isBulk, bool jobFound)
    {
        if (jobFound)
        {
            var choice = await labelTemplateResolver.ResolveAsync(clientId, speedId, isBulk);
            if (choice?.TemplateId is not null)
            {
                return choice.TemplateId.Value;
            }
        }

        return await GetDefaultTemplateIdAsync(isBulk);
    }

    private Task<int> GetDefaultBulkTemplateIdAsync() => GetDefaultTemplateIdAsync(isBulk: true);

    // Reads the FK columns directly (not the nav properties) so a NULL FK
    // doesn't NRE - the nav-property load path was the cause of the
    // tenant-wide 500 on US medical-staging in the legacy.
    private async Task<int> GetDefaultTemplateIdAsync(bool isBulk)
    {
        var settings = await Context.TblSettings
            .Select(s => new { s.DefaultJobLabelId, s.DefaultBulkLabelId })
            .FirstOrDefaultAsync();

        var sameDefault  = isBulk ? settings?.DefaultBulkLabelId : settings?.DefaultJobLabelId;
        var otherDefault = isBulk ? settings?.DefaultJobLabelId  : settings?.DefaultBulkLabelId;

        if (sameDefault is not null)
        {
            return sameDefault.Value;
        }

        var labelId = await FirstTemplateIdAsync(TemplateTypeLabel);
        if (labelId is not null)
        {
            return labelId.Value;
        }

        var crossId = otherDefault ?? await FirstTemplateIdAsync(null);
        if (crossId is not null)
        {
            logger.LogWarning(
                "No {Wanted} label template configured; using AlertTemplate {TemplateId} instead. " +
                "Set tblSetting.{Setting} to choose one explicitly",
                isBulk ? "bulk" : "job", crossId.Value,
                isBulk ? "DefaultBulkLabelId" : "DefaultJobLabelId");
            return crossId.Value;
        }

        throw new InvalidOperationException(
            "No label template is configured for this tenant, so labels cannot be printed. " +
            "Ask ops to set up a label (AlertTemplate) and set tblSetting.DefaultJobLabelId / DefaultBulkLabelId.");
    }

    private Task<int?> FirstTemplateIdAsync(int? templateType) =>
        Context.AlertTemplates
            .Where(a => templateType == null || a.TemplateType == templateType)
            .OrderBy(a => a.Id)
            .Select(a => (int?)a.Id)
            .FirstOrDefaultAsync();

    // Bulk-label flow gate. Single-job label scope checks live in
    // INpScopeGuard. Bulk-label flows route through AlertLabel whose SP
    // does not yet accept @NpAgentId - we cannot guarantee the rendered
    // PDF excludes other NPs' jobs, so block NP callers until the
    // package SP is extended.
    private async Task EnsureBulkLabelFlowSupportedForNpAsync()
    {
        var scope = await npScopeResolver.ResolveAsync();
        if (scope.IsAdmin)
        {
            return;
        }

        throw new NpLabelScopeException(
            "Bulk label print is not yet available for NP users. " +
            "Please print labels one at a time from the job detail panel.");
    }

    // ─────────────────────────────────────────────────────────────────
    // Legacy-proxy helpers (used only by SendPodEmailAsync +
    // GetLineHaulManifestCsvAsync). Preserved verbatim from the P14
    // interim proxy service so the two still-proxied endpoints keep
    // working when RunViewerLabelProxyUrl is set.
    // ─────────────────────────────────────────────────────────────────
    private static string BuildManifestQuery(LabelRequest r)
    {
        var qs = new List<string>();
        if (r.BookDate.HasValue)
        {
            qs.Add($"runDate={Uri.EscapeDataString(r.BookDate.Value.ToString("O"))}");
        }

        if (!string.IsNullOrEmpty(r.RunName))
        {
            qs.Add($"runName={Uri.EscapeDataString(r.RunName)}");
        }

        if (r.DepotId.HasValue)
        {
            qs.Add($"depotId={r.DepotId}");
        }

        if (!string.IsNullOrEmpty(r.ClientIds))
        {
            qs.Add($"clientIds={Uri.EscapeDataString(r.ClientIds)}");
        }

        if (!string.IsNullOrEmpty(r.SpeedIds))
        {
            qs.Add($"speedIds={Uri.EscapeDataString(r.SpeedIds)}");
        }

        return "/Home/Labels/LineHaulManifest?" + string.Join('&', qs);
    }

    private async Task<byte[]> ProxyGetBytesAsync(string path, string tag, MediaTypeWithQualityHeaderValue accept)
    {
        var baseUrl = ProxyBase;
        if (string.IsNullOrWhiteSpace(baseUrl))
        {
            throw new InvalidOperationException(
                $"Route Viewer legacy proxy ({tag}) requires env var `RunViewerLabelProxyUrl`. Label " +
                "PDF endpoints no longer need this - only LineHaulManifest CSV + SendPOD still proxy.");
        }
        var url = baseUrl.TrimEnd('/') + path;
        using var req = new HttpRequestMessage(HttpMethod.Get, url);
        req.Headers.Accept.Add(accept);
        AddAuth(req);
        logger.LogInformation("Legacy proxy GET {Tag} -> {Url}", tag, url);
        var resp = await httpClient.SendAsync(req);
        if (!resp.IsSuccessStatusCode)
        {
            var body = await resp.Content.ReadAsStringAsync();
            throw new InvalidOperationException(
                $"Legacy proxy {tag} returned {(int)resp.StatusCode}: {body}");
        }
        return await resp.Content.ReadAsByteArrayAsync();
    }

    private static void AddAuth(HttpRequestMessage req)
    {
        var token = ProxyToken;
        if (!string.IsNullOrEmpty(token))
        {
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        }
    }
}
