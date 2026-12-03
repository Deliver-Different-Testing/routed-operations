// Message Centre pure rules: what a receiver reads, what status dispatch sees,
// and that a scheduled time lands on the right UTC instant.
using RoutedOperations.Core.Application.Services.MessageCentre;
using Xunit;

namespace RoutedOperations.Tests.Services.MessageCentre;

public class MessageCentreRulesTests
{
    private static readonly MessageCentreRules.JobFields Jane =
        new("JANE SMITH", "E10683T", "Kitchen Things", "12 Queen St, Albany", "Tuesday 3 December", "between 9am and 1pm");

    [Fact]
    public void Render_fills_every_placeholder()
    {
        var text = MessageCentreRules.Render(
            "Hi [FirstName], your delivery from [Sender] is coming on [Date] [Window]. Ref [JobNumber]", Jane);
        Assert.Equal("Hi Jane, your delivery from Kitchen Things is coming on Tuesday 3 December between 9am and 1pm. Ref E10683T", text);
    }

    [Fact]
    public void Render_leaves_no_gaps_when_a_value_is_unknown()
    {
        var text = MessageCentreRules.Render(
            "Hi [FirstName], your delivery is coming today [Window]. Ref [JobNumber]",
            new MessageCentreRules.JobFields(null, "E1", null, null, null, null));
        Assert.Equal("Hi, your delivery is coming today. Ref E1", text);
    }

    [Fact]
    public void Render_keeps_email_paragraphs()
    {
        var text = MessageCentreRules.Render("Hi [FirstName],\n\nRef [JobNumber]", Jane);
        Assert.Equal("Hi Jane,\n\nRef E10683T", text);
    }

    [Fact]
    public void Render_leaves_unknown_placeholders_alone()
    {
        Assert.Equal("Code [GateCode]", MessageCentreRules.Render("Code [GateCode]", Jane));
    }

    [Fact]
    public void Every_template_renders_without_leftover_placeholders()
    {
        foreach (var t in MessageCentreRules.Templates)
        {
            foreach (var body in new[] { t.Sms, t.Email, t.Subject })
                Assert.DoesNotContain("[", MessageCentreRules.Render(body, Jane));
        }
    }

    [Theory]
    [InlineData(2, null, "Scheduled")]
    [InlineData(1, null, "Held")]
    [InlineData(4, null, "Sent")]
    [InlineData(5, null, "Failed")]
    [InlineData(6, null, "Cancelled")]
    [InlineData(null, "could not queue", "Failed")]
    public void Text_and_email_status_comes_from_the_outbox(int? outbox, string? failure, string expected)
    {
        Assert.Equal(expected, MessageCentreRules.Status(2, outbox, null, null, null, failure));
    }

    [Theory]
    [InlineData("scheduled", null, "Scheduled")]
    [InlineData("dialling", null, "Sending")]
    [InlineData("completed", "confirmed", "Answered")]
    [InlineData("completed", "voicemail", "NoAnswer")]
    [InlineData("completed", "no_answer", "NoAnswer")]
    [InlineData("failed", "failed", "Failed")]
    [InlineData("completed", "failed", "Failed")]
    public void Call_status_comes_from_dfrnt_voice(string callStatus, string? result, string expected)
    {
        Assert.Equal(expected, MessageCentreRules.Status(3, null, callStatus, result, null, null));
    }

    [Fact]
    public void Cancelled_wins_over_everything()
    {
        Assert.Equal("Cancelled", MessageCentreRules.Status(2, 2, null, null, DateTime.UtcNow, null));
    }

    [Theory]
    [InlineData("Yes thanks", "Replied")]
    [InlineData("Yes", "Confirmed")]
    [InlineData("yes!", "Confirmed")]
    [InlineData("N", "Reschedule")]
    [InlineData("No problem", "Replied")]
    [InlineData("No worries", "Replied")]
    [InlineData("Ok so I'm not home", "Replied")]
    [InlineData("Ok, but I need it Friday", "Replied")]
    [InlineData("  y", "Confirmed")]
    [InlineData("NO not home Tuesday", "Replied")]
    [InlineData("Can you leave it at the back door?", "Replied")]
    [InlineData("Yesterday was better", "Replied")]
    public void Text_replies_are_read_conservatively(string body, string expected)
    {
        Assert.Equal(expected, MessageCentreRules.OutcomeFromReply(body));
    }

    [Fact]
    public void Job_outcome_prefers_a_decision_over_a_reply_and_the_newest_decision()
    {
        var t = new DateTime(2026, 12, 2, 1, 0, 0, DateTimeKind.Utc);
        Assert.Equal("Reschedule", MessageCentreRules.JobOutcome(new (string?, DateTime)[]
        {
            ("Confirmed", t), ("Reschedule", t.AddHours(1)), ("Replied", t.AddHours(2)), (null, t.AddHours(3)),
        }));
        Assert.Equal("Replied", MessageCentreRules.JobOutcome(new (string?, DateTime)[] { ("Replied", t) }));
        Assert.Null(MessageCentreRules.JobOutcome(Array.Empty<(string?, DateTime)>()));
    }

    [Fact]
    public void Local_time_is_converted_with_the_tenant_zone()
    {
        // NZDT is UTC+13 in December.
        var utc = MessageCentreRules.LocalToUtc("2026-12-03T09:00", "Pacific/Auckland");
        Assert.Equal(new DateTime(2026, 12, 2, 20, 0, 0, DateTimeKind.Utc), utc);
        Assert.Equal(DateTimeKind.Utc, utc!.Value.Kind);
        Assert.Null(MessageCentreRules.LocalToUtc("tomorrow", "Pacific/Auckland"));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("Not/AZone")]
    public void Local_time_without_a_usable_zone_is_refused_not_read_as_UTC(string? zone)
    {
        Assert.Throws<ArgumentException>(() => MessageCentreRules.LocalToUtc("2026-12-03T09:00", zone));
    }

    [Fact]
    public void Wall_clock_without_a_usable_zone_is_refused_for_display_too()
    {
        Assert.Null(MessageCentreRules.WallToUtc(new DateTime(2026, 12, 3, 9, 0, 0), null));
        Assert.Null(MessageCentreRules.WallToUtc(new DateTime(2026, 12, 3, 9, 0, 0), "Not/AZone"));
        Assert.Equal(new DateTime(2026, 12, 2, 20, 0, 0, DateTimeKind.Utc),
            MessageCentreRules.WallToUtc(new DateTime(2026, 12, 3, 9, 0, 0), "Pacific/Auckland"));
    }

    [Fact]
    public void Over_long_text_is_refused_and_normal_text_passes()
    {
        MessageCentreRules.CheckLengths("Hi [FirstName]", "<p>Hello</p>", "Your delivery", "Ask for the gate code", "9am to 1pm");
        Assert.Throws<ArgumentException>(() => MessageCentreRules.CheckLengths(new string('a', 1001), null, null, null, null));
        Assert.Throws<ArgumentException>(() => MessageCentreRules.CheckLengths(null, new string('a', 20001), null, null, null));
        Assert.Throws<ArgumentException>(() => MessageCentreRules.CheckLengths(null, null, new string('a', 201), null, null));
        Assert.Throws<ArgumentException>(() => MessageCentreRules.CheckLengths(null, null, null, new string('a', 501), null));
        Assert.Throws<ArgumentException>(() => MessageCentreRules.CheckLengths(null, null, null, null, new string('a', 101)));
    }

    [Theory]
    [InlineData(2601, true)]
    [InlineData(2627, true)]
    [InlineData(547, false)]
    public void Duplicate_key_errors_are_recognised(int number, bool expected)
    {
        Assert.Equal(expected, MessageCentreRules.IsDuplicateKeyNumber(number));
    }

    [Theory]
    [InlineData("021 555 123", "NZ", "+6421555123")]
    [InlineData("+64 21 555 123", "AU", "+6421555123")]
    [InlineData("0064 21 555 123", "NZ", "+6421555123")]
    [InlineData("(816) 944-8377", "US", "+18169448377")]
    [InlineData("0412 345 678", "AU", "+61412345678")]
    [InlineData("12345", "NZ", null)]
    [InlineData("021 555 123", "", null)]
    public void Numbers_are_made_dialable(string number, string country, string? expected)
    {
        Assert.Equal(expected, MessageCentreRules.ToE164(number, country));
    }

    [Theory]
    [InlineData("jane@example.co.nz", true)]
    [InlineData("jane at example", false)]
    [InlineData("", false)]
    public void Email_shape(string value, bool ok) => Assert.Equal(ok, MessageCentreRules.LooksLikeEmail(value));

    [Fact]
    public void Spoken_date_follows_the_tenant_country()
    {
        var d = new DateTime(2026, 12, 3);
        Assert.Equal("Thursday 3 December", MessageCentreRules.SpokenDate(d));
        Assert.Equal("Thursday, December 3", MessageCentreRules.SpokenDate(d, "US"));
    }
}
