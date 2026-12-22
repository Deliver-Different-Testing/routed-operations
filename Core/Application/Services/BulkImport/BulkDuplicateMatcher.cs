// UC #1194. The rule for "this row looks like a job the client already has".
// Pure, so the rule is tested on its own; BulkImportDuplicateCheck loads the
// candidate jobs (same client, same day, not cancelled) and asks this which match.
//
// A row matches an existing job when either
//  - Autogenerate Job Number is off and the job numbers are equal (trimmed,
//    case-insensitive), or
//  - the delivery address is the same AND every customer reference the row has is
//    the same. Address = street (with or without the company in front, as
//    ucjbToAddr is "Company, Street" and DeliveryAddressLine3/4 hold number and
//    street) + suburb or city (line 5 or 6) + postcode or zip (line 7), compared
//    after normalising. A part the row leaves blank is not compared; the street
//    is required.
using RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;

namespace RoutedOperations.Core.Application.Services.BulkImport;

public static class BulkDuplicateMatcher
{
    // tucJobStatus 1000 = Void. ucjbVoid = 1 is the other way a job is cancelled.
    public const int VoidStatus = 1000;

    public sealed record ExistingJob(
        string JobNumber,
        string ToAddr,
        string Line1,
        string Line3,
        string Line4,
        string Line5,
        string Line6,
        string Line7,
        string RefA,
        string RefB,
        int? StatusId,
        DateTime? CreatedTime,
        bool Archived);

    public static bool Matches(BulkDuplicateCheckRow row, ExistingJob job, bool autogenerateJobNumber)
    {
        if (!autogenerateJobNumber && SameJobNumber(row.JobNumber, job.JobNumber))
        {
            return true;
        }

        return SameAddress(row, job) && SameRef(row.ClientRefA, job.RefA) && SameRef(row.ClientRefB, job.RefB);
    }

    private static bool SameJobNumber(string rowNumber, string jobNumber) =>
        !string.IsNullOrWhiteSpace(rowNumber)
        && string.Equals(rowNumber.Trim(), jobNumber?.Trim(), StringComparison.OrdinalIgnoreCase);

    private static bool SameAddress(BulkDuplicateCheckRow row, ExistingJob job)
    {
        var street = Text(row.ToAddress);
        if (street.Length == 0)
        {
            return false;
        }

        var rowStreets = new HashSet<string> { street, Text($"{row.ToCompany} {row.ToAddress}") };
        var jobStreets = new[]
        {
            Text(job.ToAddr),
            Text($"{job.Line3} {job.Line4}"),
            Text($"{job.Line1} {job.Line3} {job.Line4}"),
        };
        if (!jobStreets.Any(s => s.Length > 0 && rowStreets.Contains(s)))
        {
            return false;
        }

        var locality = Text(string.IsNullOrWhiteSpace(row.ToSuburb) ? row.ToCity : row.ToSuburb);
        if (locality.Length > 0 && locality != Text(job.Line5) && locality != Text(job.Line6))
        {
            return false;
        }

        var postcode = Code(string.IsNullOrWhiteSpace(row.ToPostCode) ? row.ToZipCode : row.ToPostCode);
        return postcode.Length == 0 || postcode == Code(job.Line7);
    }

    private static bool SameRef(string rowRef, string jobRef)
    {
        var wanted = Text(rowRef);
        return wanted.Length == 0 || wanted == Text(jobRef);
    }

    // Lower case, punctuation to spaces, runs of spaces to one, trimmed.
    // "Ingram Micro,  25 Falcon Crescent" -> "ingram micro 25 falcon crescent".
    public static string Text(string value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return "";
        }

        var chars = value.Trim().ToLowerInvariant().Select(c => char.IsLetterOrDigit(c) ? c : ' ').ToArray();
        return string.Join(' ', new string(chars).Split(' ', StringSplitOptions.RemoveEmptyEntries));
    }

    // Letters and digits only, leading zeros dropped: the US zip column lost the
    // zero of 02210 and NZ stores 0616 as 616.
    public static string Code(string value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return "";
        }

        return new string(value.Where(char.IsLetterOrDigit).ToArray()).ToLowerInvariant().TrimStart('0');
    }
}
