// Message Centre pure logic: templates and placeholders, the one status each
// notification shows whatever its channel, and the outcome a call result
// implies. No I/O, so MessageCentreRulesTests covers it directly.
using System.Globalization;
using System.Text.RegularExpressions;
using RoutedOperations.Core.Application.Dtos.MessageCentre;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Core.Application.Services.MessageCentre;

public static partial class MessageCentreRules
{
    public const string Sms = "Sms";
    public const string Email = "Email";
    public const string Call = "Call";

    public static readonly string[] Outcomes = { "Confirmed", "Declined", "Reschedule", "Replied" };

    public static byte? ChannelCode(string? channel) => channel switch
    {
        Sms => RoMessageCentreNotification.ChannelSms,
        Email => RoMessageCentreNotification.ChannelEmail,
        Call => RoMessageCentreNotification.ChannelCall,
        _ => null,
    };

    public static string ChannelName(byte code) => code switch
    {
        RoMessageCentreNotification.ChannelSms => Sms,
        RoMessageCentreNotification.ChannelEmail => Email,
        _ => Call,
    };

    /// <summary>Starter templates. [Placeholders] are filled per job by
    /// Render; anything the job doesn't know is dropped with its sentence
    /// spacing tidied.</summary>
    public static readonly IReadOnlyList<MessageTemplateDto> Templates = new List<MessageTemplateDto>
    {
        new()
        {
            Key = "delivery-today",
            Name = "Delivery today",
            Subject = "Your delivery [JobNumber] is coming today",
            Sms = "Hi [FirstName], your delivery from [Sender] is coming today [Window]. Reply YES to confirm, or NO if that doesn't suit. Ref [JobNumber]",
            Email = "Hi [FirstName],\n\nYour delivery from [Sender] is coming today [Window] to [Address].\n\nIf that doesn't suit, just reply to this email and we'll be in touch.\n\nReference: [JobNumber]",
            CallScript = "",
        },
        new()
        {
            Key = "delivery-tomorrow",
            Name = "Delivery tomorrow",
            Subject = "Your delivery [JobNumber] is coming on [Date]",
            Sms = "Hi [FirstName], your delivery from [Sender] is coming on [Date] [Window]. Reply YES to confirm, or NO if that doesn't suit. Ref [JobNumber]",
            Email = "Hi [FirstName],\n\nYour delivery from [Sender] is booked for [Date] [Window] to [Address].\n\nIf that doesn't suit, just reply to this email and we'll be in touch.\n\nReference: [JobNumber]",
            CallScript = "",
        },
        new()
        {
            Key = "running-late",
            Name = "Running late",
            Subject = "Your delivery [JobNumber] is running late",
            Sms = "Hi [FirstName], sorry, your delivery from [Sender] is running late. We now expect to be with you [Window]. Ref [JobNumber]",
            Email = "Hi [FirstName],\n\nSorry, your delivery from [Sender] is running late. We now expect to be with you [Window].\n\nReference: [JobNumber]",
            CallScript = "Apologise that the delivery is running late before asking whether the new time suits.",
        },
        new() { Key = "custom", Name = "Write my own", Subject = "", Sms = "", Email = "", CallScript = "" },
    };

    public record JobFields(string? Name, string? JobNumber, string? Sender, string? Address, string? Date, string? Window);

    public static string FirstName(string? name)
    {
        var first = (name ?? "").Trim().Split(' ', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() ?? "";
        return first.Length > 1 && first.All(c => !char.IsLetter(c) || char.IsUpper(c))
            ? CultureInfo.InvariantCulture.TextInfo.ToTitleCase(first.ToLowerInvariant())
            : first;
    }

    /// <summary>Fill [Placeholders]. An unknown value leaves no gap: "Hi [FirstName]," with no name reads "Hi,".</summary>
    public static string Render(string? template, JobFields f)
    {
        if (string.IsNullOrEmpty(template)) return "";
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["FirstName"] = FirstName(f.Name),
            ["Name"] = (f.Name ?? "").Trim(),
            ["JobNumber"] = (f.JobNumber ?? "").Trim(),
            ["Sender"] = (f.Sender ?? "").Trim(),
            ["Address"] = (f.Address ?? "").Trim(),
            ["Date"] = (f.Date ?? "").Trim(),
            ["Window"] = (f.Window ?? "").Trim(),
        };
        var text = Placeholder().Replace(template, m =>
            values.TryGetValue(m.Groups[1].Value, out var v) ? v : m.Value);
        // Tidy what an empty value leaves behind, line by line so paragraphs stay.
        var lines = text.Split('\n').Select(line =>
        {
            line = MultiSpace().Replace(line, " ");
            line = SpaceBeforePunctuation().Replace(line, "$1");
            line = line.Replace("from  ", "from ").Replace("Hi ,", "Hi,");
            return line.TrimEnd();
        });
        return string.Join('\n', lines).Trim();
    }

    /// <summary>"Tuesday 3 December".</summary>
    public static string SpokenDate(DateTime date) =>
        date.ToString("dddd d MMMM", CultureInfo.GetCultureInfo("en-NZ"));

    /// <summary>The one status a notification shows.</summary>
    public static string Status(byte channel, int? outboxStatus, string? callStatus, string? callResult,
        DateTime? cancelledUtc, string? failureReason)
    {
        if (cancelledUtc.HasValue) return "Cancelled";
        if (channel == RoMessageCentreNotification.ChannelCall)
        {
            return callStatus switch
            {
                "scheduled" => "Scheduled",
                "dialling" => "Sending",
                "cancelled" => "Cancelled",
                "failed" => "Failed",
                "completed" => callResult switch
                {
                    "no_answer" or "busy" or "voicemail" => "NoAnswer",
                    _ => "Answered",
                },
                _ => failureReason != null ? "Failed" : "Scheduled",
            };
        }
        return outboxStatus switch
        {
            1 => "Held",
            2 => "Scheduled",
            3 => "Sending",
            4 => "Sent",
            5 => "Failed",
            6 => "Cancelled",
            _ => failureReason != null ? "Failed" : "Scheduled",
        };
    }

    public static bool IsPending(string status) => status is "Scheduled" or "Held" or "Sending";

    /// <summary>What a call's result tells dispatch. Null = nothing decided.</summary>
    public static string? OutcomeFromCall(string? result) => result switch
    {
        "confirmed" => "Confirmed",
        "declined" => "Declined",
        "reschedule" => "Reschedule",
        _ => null,
    };

    /// <summary>A YES / NO text reply read as an outcome; anything else is just "Replied".</summary>
    public static string OutcomeFromReply(string? body)
    {
        var word = Regex.Match(body ?? "", @"^\s*([A-Za-z]+)").Groups[1].Value.ToUpperInvariant();
        return word switch
        {
            "YES" or "Y" or "YEP" or "YEAH" or "CONFIRM" or "CONFIRMED" or "OK" or "OKAY" => "Confirmed",
            "NO" or "N" or "NOPE" => "Reschedule",
            _ => "Replied",
        };
    }

    /// <summary>The strongest outcome across a job's notifications: an explicit
    /// decision beats "Replied"; the newest decision wins.</summary>
    public static string? JobOutcome(IEnumerable<(string? Outcome, DateTime At)> outcomes)
    {
        var list = outcomes.Where(o => !string.IsNullOrEmpty(o.Outcome)).OrderByDescending(o => o.At).ToList();
        return list.FirstOrDefault(o => o.Outcome != "Replied").Outcome ?? list.FirstOrDefault().Outcome;
    }

    /// <summary>"yyyy-MM-ddTHH:mm" in the tenant's zone -> UTC. Null when unparseable.</summary>
    public static DateTime? LocalToUtc(string? local, string? timeZoneId)
    {
        if (string.IsNullOrWhiteSpace(local)) return null;
        if (!DateTime.TryParseExact(local, new[] { "yyyy-MM-ddTHH:mm", "yyyy-MM-ddTHH:mm:ss" },
                CultureInfo.InvariantCulture, DateTimeStyles.None, out var wall))
            return null;
        // A missing or unknown zone is refused: reading the wall clock as UTC would send hours early or late.
        return WallToUtc(wall, timeZoneId)
               ?? throw new ArgumentException("Your session has no usable time zone, so the send time can't be set. Sign in again.");
    }

    /// <summary>A wall-clock time in the tenant's zone as UTC. Null when the zone is missing or unknown.</summary>
    public static DateTime? WallToUtc(DateTime local, string? timeZoneId)
    {
        if (string.IsNullOrEmpty(timeZoneId)) return null;
        try
        {
            var zone = TimeZoneInfo.FindSystemTimeZoneById(timeZoneId);
            var wall = DateTime.SpecifyKind(local, DateTimeKind.Unspecified);
            if (zone.IsInvalidTime(wall)) wall = wall.AddHours(1); // the hour skipped at the clock change
            return TimeZoneInfo.ConvertTimeToUtc(wall, zone);
        }
        catch (Exception ex) when (ex is TimeZoneNotFoundException or InvalidTimeZoneException)
        {
            return null;
        }
    }

    /// <summary>Caps on what dispatch can type, so nothing is silently cut off later.</summary>
    public static void CheckLengths(string? sms, string? emailBody, string? subject, string? callScript, string? window)
    {
        if ((sms?.Length ?? 0) > 1000) throw new ArgumentException("The text message is too long (1000 characters at most).");
        if ((emailBody?.Length ?? 0) > 20000) throw new ArgumentException("The email is too long (20000 characters at most).");
        if ((subject?.Length ?? 0) > 200) throw new ArgumentException("The email subject is too long (200 characters at most).");
        if ((callScript?.Length ?? 0) > 500) throw new ArgumentException("The call notes are too long (500 characters at most).");
        if ((window?.Length ?? 0) > 100) throw new ArgumentException("The delivery window is too long (100 characters at most).");
    }

    /// <summary>SQL Server duplicate-key errors (unique index / constraint).</summary>
    public static bool IsDuplicateKeyNumber(int number) => number is 2601 or 2627;

    /// <summary>E.164 for DFRNT Voice: "+..." kept, "00" -> "+", a leading 0
    /// gets the country's dial code. Null when it can't be made one.</summary>
    public static string? ToE164(string? number, string? countryCode)
    {
        if (string.IsNullOrWhiteSpace(number)) return null;
        var plus = number.TrimStart().StartsWith('+');
        var digits = new string(number.Where(char.IsDigit).ToArray());
        if (digits.Length < 7) return null;
        if (plus) return "+" + digits;
        if (digits.StartsWith("00")) return "+" + digits[2..];
        var dial = (countryCode ?? "").Trim().ToUpperInvariant() switch
        {
            "NZ" => "64", "AU" => "61", "US" or "CA" => "1", "GB" or "UK" => "44", _ => null,
        };
        if (dial == null) return null;
        if (dial == "1") return digits.Length == 10 ? "+1" + digits : digits.Length == 11 && digits[0] == '1' ? "+" + digits : null;
        if (digits.StartsWith('0')) return "+" + dial + digits[1..];
        return digits.StartsWith(dial) ? "+" + digits : "+" + dial + digits;
    }

    public static bool LooksLikeEmail(string? value) =>
        !string.IsNullOrWhiteSpace(value) && EmailShape().IsMatch(value.Trim());

    [GeneratedRegex(@"\[([A-Za-z]+)\]")]
    private static partial Regex Placeholder();

    [GeneratedRegex(@"[ \t]{2,}")]
    private static partial Regex MultiSpace();

    [GeneratedRegex(@"\s+([.,!?])")]
    private static partial Regex SpaceBeforePunctuation();

    [GeneratedRegex(@"^[^@\s]+@[^@\s]+\.[^@\s]+$")]
    private static partial Regex EmailShape();
}
