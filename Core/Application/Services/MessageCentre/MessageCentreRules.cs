// Message Centre pure logic: templates and placeholders, the one status each
// notification shows whatever its channel, and the outcome a call result
// implies. No I/O, so MessageCentreRulesTests covers it directly.
using System.Globalization;
using System.Net;
using PhoneNumbers;
using System.Text.RegularExpressions;
using RoutedOperations.Core.Application.Dtos.MessageCentre;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Core.Application.Services.MessageCentre;

public static partial class MessageCentreRules
{
    public const string Sms = "Sms";
    public const string Email = "Email";
    public const string Call = "Call";

    public const string RepliedOutcome = "Replied";

    public static readonly string[] Outcomes = ["Confirmed", "Declined", "Reschedule", "Replied"];

    public static byte? ChannelCode(string? channel) => channel switch
    {
        Sms => RoMessageCentreNotification.ChannelSms,
        Email => RoMessageCentreNotification.ChannelEmail,
        Call => RoMessageCentreNotification.ChannelCall,
        _ => null
    };

    public static string ChannelName(byte code) => code switch
    {
        RoMessageCentreNotification.ChannelSms => Sms,
        RoMessageCentreNotification.ChannelEmail => Email,
        _ => Call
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
            CallScript = ""
        },
        new()
        {
            Key = "delivery-tomorrow",
            Name = "Delivery tomorrow",
            Subject = "Your delivery [JobNumber] is coming on [Date]",
            Sms = "Hi [FirstName], your delivery from [Sender] is coming on [Date] [Window]. Reply YES to confirm, or NO if that doesn't suit. Ref [JobNumber]",
            Email = "Hi [FirstName],\n\nYour delivery from [Sender] is booked for [Date] [Window] to [Address].\n\nIf that doesn't suit, just reply to this email and we'll be in touch.\n\nReference: [JobNumber]",
            CallScript = ""
        },
        new()
        {
            Key = "running-late",
            Name = "Running late",
            Subject = "Your delivery [JobNumber] is running late",
            Sms = "Hi [FirstName], sorry, your delivery from [Sender] is running late. We now expect to be with you [Window]. Ref [JobNumber]",
            Email = "Hi [FirstName],\n\nSorry, your delivery from [Sender] is running late. We now expect to be with you [Window].\n\nReference: [JobNumber]",
            CallScript = "Apologise that the delivery is running late before asking whether the new time suits."
        },
        new() { Key = "custom", Name = "Write my own", Subject = "", Sms = "", Email = "", CallScript = "" }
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
    public static string Render(string? template, JobFields f) => Render(template, f, null);

    /// <summary>Plain text for the subject and text messages; an HTML email body goes through RenderEmailHtml.</summary>
    public static string RenderSubject(string? template, JobFields f) => Render(template, f, null);

    /// <summary>HTML email body: every receiver-controlled value is HTML-encoded as it is merged, and line breaks
    /// become br tags. The dispatcher's own template text is left as typed.</summary>
    public static string RenderEmailHtml(string? template, JobFields f) =>
        Render(template, f, WebUtility.HtmlEncode).Replace("\r", "").Replace("\n", "<br>\n");

    private static string Render(string? template, JobFields f, Func<string, string>? escape)
    {
        if (string.IsNullOrEmpty(template))
        {
            return "";
        }

        var enc = escape ?? (v => v);
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["FirstName"] = enc(FirstName(f.Name)),
            ["Name"] = enc((f.Name ?? "").Trim()),
            ["JobNumber"] = enc((f.JobNumber ?? "").Trim()),
            ["Sender"] = enc((f.Sender ?? "").Trim()),
            ["Address"] = enc((f.Address ?? "").Trim()),
            ["Date"] = enc((f.Date ?? "").Trim()),
            ["Window"] = enc((f.Window ?? "").Trim())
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
    public static string SpokenDate(DateTime date, string? countryCode = null) =>
        string.Equals(countryCode, "US", StringComparison.OrdinalIgnoreCase)
            ? date.ToString("dddd, MMMM d", CultureInfo.GetCultureInfo("en-US"))
            : date.ToString("dddd d MMMM", CultureInfo.GetCultureInfo("en-NZ"));

    /// <summary>The one status a notification shows.</summary>
    public static string Status(byte channel, int? outboxStatus, string? callStatus, string? callResult,
        DateTime? cancelledUtc, string? failureReason)
    {
        if (cancelledUtc.HasValue)
        {
            return "Cancelled";
        }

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
                    // A finished call that never connected must not read as answered.
                    "failed" or "error" or "unreachable" or "rejected" => "Failed",
                    _ => "Answered"
                },
                _ => failureReason != null ? "Failed" : "Scheduled"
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
            _ => failureReason != null ? "Failed" : "Scheduled"
        };
    }

    public static bool IsPending(string status) => status is "Scheduled" or "Held" or "Sending";

    /// <summary>What a call's result tells dispatch. Null = nothing decided.</summary>
    public static string? OutcomeFromCall(string? result) => result switch
    {
        "confirmed" => "Confirmed",
        "declined" => "Declined",
        "reschedule" => "Reschedule",
        _ => null
    };

    /// <summary>A bare YES / NO text reply (ignoring case and surrounding punctuation) read as an outcome; anything else is just "Replied".</summary>
    public static string OutcomeFromReply(string? body)
    {
        // Only a bare token counts: "No problem" or "Ok, but I need it Friday" stay "Replied" for dispatch to read.
        var word = Regex.Match(body ?? "", @"^[\s\p{P}]*([A-Za-z]+)[\s\p{P}]*$").Groups[1].Value.ToUpperInvariant();
        return word switch
        {
            "YES" or "Y" or "YEP" or "YEAH" or "CONFIRM" or "CONFIRMED" or "OK" or "OKAY" => "Confirmed",
            "NO" or "N" or "NOPE" => "Reschedule",
            _ => RepliedOutcome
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
        if (string.IsNullOrWhiteSpace(local))
        {
            return null;
        }

        if (!DateTime.TryParseExact(local, ["yyyy-MM-ddTHH:mm", "yyyy-MM-ddTHH:mm:ss"],
                CultureInfo.InvariantCulture, DateTimeStyles.None, out var wall))
        {
            return null;
        }

        // A missing or unknown zone is refused: reading the wall clock as UTC would send hours early or late.
        return WallToUtc(wall, timeZoneId)
               ?? throw new ArgumentException("Your session has no usable time zone, so the send time can't be set. Sign in again.");
    }

    /// <summary>A wall-clock time in the tenant's zone as UTC. Null when the zone is missing or unknown.</summary>
    public static DateTime? WallToUtc(DateTime local, string? timeZoneId)
    {
        if (string.IsNullOrEmpty(timeZoneId))
        {
            return null;
        }

        try
        {
            var zone = TimeZoneInfo.FindSystemTimeZoneById(timeZoneId);
            var wall = DateTime.SpecifyKind(local, DateTimeKind.Unspecified);
            if (zone.IsInvalidTime(wall))
            {
                wall = wall.AddHours(1); // the hour skipped at the clock change
            }

            return TimeZoneInfo.ConvertTimeToUtc(wall, zone);
        }
        catch (Exception ex) when (ex is TimeZoneNotFoundException or InvalidTimeZoneException)
        {
            return null;
        }
    }

    /// <summary>Shown on a call row whose booking request timed out: Voice may or may not have booked it.</summary>
    public const string AmbiguousCallReason = "Check before retrying";

    public const string LandlineReason = "Landline, text not sent";

    /// <summary>Longest booking reference DFRNT Voice accepts.</summary>
    public const int MaxCallRefLength = 100;

    /// <summary>The address or number a channel goes to: the email address, the E.164 number for a call, the raw mobile for a text.</summary>
    public static string? ChooseRecipient(byte channel, string? mobile, string? email, string? countryCode) => channel switch
    {
        RoMessageCentreNotification.ChannelEmail => email,
        RoMessageCentreNotification.ChannelCall => ToE164(mobile, countryCode),
        _ => mobile
    };

    /// <summary>Why a receiver can't be reached on this channel, or null when they can.</summary>
    public static string? RecipientSkipReason(byte channel, string? recipient, string? countryCode)
    {
        if (string.IsNullOrWhiteSpace(recipient)
            || (channel == RoMessageCentreNotification.ChannelEmail && !LooksLikeEmail(recipient)))
        {
            return channel switch
            {
                RoMessageCentreNotification.ChannelEmail => "No email address for the receiver.",
                RoMessageCentreNotification.ChannelCall => "No phone number that can be dialled.",
                _ => "No mobile number for the receiver."
            };
        }
        if (channel == RoMessageCentreNotification.ChannelSms && IsLandline(recipient, countryCode))
        {
            return LandlineReason;
        }

        return null;
    }

    /// <summary>True only when libphonenumber says the number is a fixed line. Mobile, fixed-line-or-mobile
    /// (US, CA), unknown and unparseable numbers are all left to try: the library has no carrier data.</summary>
    public static bool IsLandline(string? number, string? countryCode)
    {
        if (string.IsNullOrWhiteSpace(number))
        {
            return false;
        }

        var region = (countryCode ?? "").Trim().ToUpperInvariant();
        if (region == "UK")
        {
            region = "GB";
        }

        try
        {
            var util = PhoneNumberUtil.GetInstance();
            var parsed = util.Parse(number.Trim(), region.Length == 2 ? region : null);
            return util.GetNumberType(parsed) == PhoneNumberType.FIXED_LINE;
        }
        catch (NumberParseException)
        {
            return false;
        }
    }

    /// <summary>A call whose state is worth reading back from Voice: it has a booking, is not cancelled, is still
    /// open (or never read), and was last read more than the recheck interval ago.</summary>
    public static bool NeedsCallRefresh(byte channel, string? voiceCallId, DateTime? cancelledUtc, string? callStatus,
        DateTime? callCheckedUtc, DateTime nowUtc, TimeSpan recheck) =>
        channel == RoMessageCentreNotification.ChannelCall
        && !string.IsNullOrEmpty(voiceCallId)
        && cancelledUtc == null
        && (callStatus is null or "scheduled" or "dialling")
        && (callCheckedUtc == null || nowUtc - callCheckedUtc.Value > recheck);

    /// <summary>A text with replies but no stored outcome yet. A set OutcomeUtc means dispatch decided (even a cleared outcome), so it is not a candidate.</summary>
    public static bool NeedsReplyRead(byte channel, int replyCount, string? outcome, DateTime? outcomeUtc, DateTime? cancelledUtc,
        string? outcomeBy = null) =>
        channel == RoMessageCentreNotification.ChannelSms
        && replyCount > 0
        && cancelledUtc == null
        && ((string.IsNullOrEmpty(outcome) && outcomeUtc == null)
            // The reader's own placeholder "Replied" is read again, so a later real answer can replace it.
            || (outcome == RepliedOutcome && outcomeBy == "Text reply"));

    /// <summary>"Already confirmed" skip: only when dispatch asked for it and the job's outcome is Confirmed.</summary>
    public static bool SkipAsConfirmed(bool skipConfirmed, string? jobOutcome) => skipConfirmed && jobOutcome == "Confirmed";

    /// <summary>Which attempt a new call booking is for a job: the call rows it already has, not counting
    /// ones whose booking timed out (those hold this attempt's reference, so a retry re-uses it).</summary>
    public static int CallAttempt(IEnumerable<string?> existingCallFailureReasons) =>
        existingCallFailureReasons.Count(r => r != AmbiguousCallReason);

    /// <summary>The DFRNT Voice externalRef: the same for the same job and attempt, whatever batch it is sent in.</summary>
    public static string BuildCallRef(DateTime runDate, int bulkJobId, int jobId, int attempt)
    {
        var r = $"mc-{runDate:yyyyMMdd}-{bulkJobId}-{jobId}-{attempt}";
        return r.Length <= MaxCallRefLength ? r : throw new ArgumentException("Call reference is too long.");
    }

    /// <summary>Caps on what dispatch can type, so nothing is silently cut off later.</summary>
    public static void CheckLengths(string? sms, string? emailBody, string? subject, string? callScript, string? window)
    {
        if ((sms?.Length ?? 0) > 1000)
        {
            throw new ArgumentException("The text message is too long (1000 characters at most).");
        }

        if ((emailBody?.Length ?? 0) > 20000)
        {
            throw new ArgumentException("The email is too long (20000 characters at most).");
        }

        if ((subject?.Length ?? 0) > 200)
        {
            throw new ArgumentException("The email subject is too long (200 characters at most).");
        }

        if ((callScript?.Length ?? 0) > 500)
        {
            throw new ArgumentException("The call notes are too long (500 characters at most).");
        }

        if ((window?.Length ?? 0) > 100)
        {
            throw new ArgumentException("The delivery window is too long (100 characters at most).");
        }
    }

    /// <summary>SQL Server duplicate-key errors (unique index / constraint).</summary>
    public static bool IsDuplicateKeyNumber(int number) => number is 2601 or 2627;

    /// <summary>E.164 for DFRNT Voice: "+..." kept, "00" -> "+", a leading 0
    /// gets the country's dial code. Null when it can't be made one.</summary>
    public static string? ToE164(string? number, string? countryCode)
    {
        if (string.IsNullOrWhiteSpace(number))
        {
            return null;
        }

        var plus = number.TrimStart().StartsWith('+');
        var digits = new string(number.Where(char.IsDigit).ToArray());
        if (digits.Length < 7)
        {
            return null;
        }

        if (plus)
        {
            return "+" + digits;
        }

        if (digits.StartsWith("00"))
        {
            return "+" + digits[2..];
        }

        var dial = (countryCode ?? "").Trim().ToUpperInvariant() switch
        {
            "NZ" => "64", "AU" => "61", "US" or "CA" => "1", "GB" or "UK" => "44", _ => null
        };
        if (dial == null)
        {
            return null;
        }

        if (dial == "1")
        {
            return digits.Length == 10 ? "+1" + digits : digits.Length == 11 && digits[0] == '1' ? "+" + digits : null;
        }

        if (digits.StartsWith('0'))
        {
            return "+" + dial + digits[1..];
        }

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
