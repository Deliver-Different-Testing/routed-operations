// UC #1194. The server half of the duplicate check the wizard runs before it books.
// Loads the client's jobs for each day the rows book on, from tucJob and
// tucJobArchive, leaving out cancelled ones, and asks BulkDuplicateMatcher which
// rows look like one of them. Writes nothing.
//
// Both reads are bounded by client + day and use IX_Client_Date (ucjbClientID,
// ucjbDate), which exists on tucJob and tucJobArchive. ucjbDate can carry a time,
// so the day is a range, not an equality.
using System.Globalization;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;
using Serilog;
using static RoutedOperations.Core.Application.Services.BulkImport.BulkDuplicateMatcher;

namespace RoutedOperations.Core.Application.Services.BulkImport;

public partial class BulkImportServiceV2
{
    /// <summary>
    /// The rows that look like jobs the client already has on the same day, each
    /// with the job(s) it matches. A client the caller may not act for reads as
    /// not found.
    /// </summary>
    public async Task<BulkDuplicateCheckResponse> CheckDuplicates(int contactId, BulkDuplicateCheckRequest request)
    {
        var response = new BulkDuplicateCheckResponse(request.MessageId);
        var rows = request.Rows ?? new List<BulkDuplicateCheckRow>();

        var allowed = await Context.TucClients.AsNoTracking()
            .Where(_scope.CanActFor(contactId))
            .AnyAsync(c => c.UcclId == request.ClientId);
        if (!allowed)
        {
            response.Messages.Add(new Dtos.BulkImport.Common.MessageDto { Message = $"Client not found. ClientID: {request.ClientId}" });
            return response;
        }

        var byDay = rows
            .Select(r => (Row: r, Day: ParseDay(r.BookDate)))
            .Where(x => x.Day.HasValue)
            .GroupBy(x => x.Day!.Value);

        var found = new Dictionary<int, BulkDuplicateRow>();
        var candidatesRead = 0;
        foreach (var day in byDay)
        {
            var candidates = await CandidateJobs(request.ClientId, day.Key);
            candidatesRead += candidates.Count;
            foreach (var (row, _) in day)
            {
                var matches = candidates.Where(c => Matches(row, c, request.AutogenerateJobNumber)).ToList();
                if (matches.Count > 0)
                {
                    found[row.RowIndex] = new BulkDuplicateRow
                    {
                        RowIndex = row.RowIndex,
                        Matches = matches
                            .OrderBy(m => m.CreatedTime)
                            .Select(m => new BulkDuplicateJob
                            {
                                JobNumber = m.JobNumber,
                                StatusId = m.StatusId,
                                BookedTime = m.CreatedTime,
                                Archived = m.Archived,
                            })
                            .ToList(),
                    };
                }
            }
        }

        if (found.Count > 0)
        {
            var statusIds = found.Values.SelectMany(r => r.Matches).Select(m => m.StatusId).OfType<int>().Distinct().ToList();
            var names = await Context.TucJobStatuses.AsNoTracking()
                .Where(s => statusIds.Contains(s.UcjsId))
                .ToDictionaryAsync(s => s.UcjsId, s => s.UcjsName);
            foreach (var match in found.Values.SelectMany(r => r.Matches))
            {
                match.Status = match.StatusId is int id && names.TryGetValue(id, out var name) ? name : null;
            }
        }

        // In the order the rows were sent.
        response.Rows = rows.Where(r => found.ContainsKey(r.RowIndex)).Select(r => found[r.RowIndex]).Distinct().ToList();
        response.Success = true;
        Log.Information("({MessageId}) [DuplicateCheck] Client {ClientId}: {Rows} rows, {Candidates} existing jobs read, {Flagged} flagged",
            request.MessageId, request.ClientId, rows.Count, candidatesRead, response.Rows.Count);
        return response;
    }

    private async Task<List<ExistingJob>> CandidateJobs(int clientId, DateTime day)
    {
        var next = day.AddDays(1);
        var live = await Context.TucJobs.AsNoTracking()
            .Where(j => j.UcjbClientId == clientId && j.UcjbDate >= day && j.UcjbDate < next
                        && j.UcjbStatus != VoidStatus && !j.UcjbVoid)
            .Select(j => new ExistingJob(j.UcjbNumber, j.UcjbToAddr, j.DeliveryAddressLine1, j.DeliveryAddressLine3,
                j.DeliveryAddressLine4, j.DeliveryAddressLine5, j.DeliveryAddressLine6, j.DeliveryAddressLine7,
                j.UcjbClientRefa, j.UcjbClientRefb, j.UcjbStatus, j.CreatedTime, false))
            .ToListAsync();
        var archived = await Context.TucJobArchives.AsNoTracking()
            .Where(j => j.UcjbClientId == clientId && j.UcjbDate >= day && j.UcjbDate < next
                        && j.UcjbStatus != VoidStatus && !j.UcjbVoid)
            .Select(j => new ExistingJob(j.UcjbNumber, j.UcjbToAddr, j.DeliveryAddressLine1, j.DeliveryAddressLine3,
                j.DeliveryAddressLine4, j.DeliveryAddressLine5, j.DeliveryAddressLine6, j.DeliveryAddressLine7,
                j.UcjbClientRefa, j.UcjbClientRefb, j.UcjbStatus, j.CreatedTime, true))
            .ToListAsync();
        return [.. live, .. archived];
    }

    // yyyy-MM-dd, with or without a time after it.
    private static DateTime? ParseDay(string value) =>
        value is { Length: >= 10 }
        && DateTime.TryParseExact(value[..10], "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day)
            ? day
            : null;
}
