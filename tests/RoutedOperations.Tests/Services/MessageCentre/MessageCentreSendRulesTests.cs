// Message Centre send-path decisions: who gets what, landlines, call references, escaping.
using RoutedOperations.Core.Application.Services.MessageCentre;
using RoutedOperations.Core.Domain.Despatch;
using Xunit;

namespace RoutedOperations.Tests.Services.MessageCentre;

public class MessageCentreSendRulesTests
{
    private const byte Sms = RoMessageCentreNotification.ChannelSms;
    private const byte Email = RoMessageCentreNotification.ChannelEmail;
    private const byte Call = RoMessageCentreNotification.ChannelCall;

    [Theory]
    [InlineData("09 555 1234", "NZ", true)]
    [InlineData("021 555 123", "NZ", false)]
    [InlineData("+64 21 555 123", "NZ", false)]
    [InlineData("(816) 944-8377", "US", false)]
    [InlineData("not a number", "NZ", false)]
    [InlineData("", "NZ", false)]
    [InlineData("+6495551234", "", true)]
    [InlineData("095551234", "", false)]
    public void Only_a_fixed_line_is_a_landline(string number, string country, bool landline) =>
        Assert.Equal(landline, MessageCentreRules.IsLandline(number, country));

    [Fact]
    public void Landline_is_skipped_for_texts_only()
    {
        Assert.Equal("Landline, text not sent", MessageCentreRules.RecipientSkipReason(Sms, "09 555 1234", "NZ"));
        Assert.Null(MessageCentreRules.RecipientSkipReason(Call, "+6495551234", "NZ"));
        Assert.Null(MessageCentreRules.RecipientSkipReason(Sms, "021 555 123", "NZ"));
    }

    [Theory]
    [InlineData(Sms, null, "No mobile number for the receiver.")]
    [InlineData(Call, " ", "No phone number that can be dialled.")]
    [InlineData(Email, "nope", "No email address for the receiver.")]
    public void Missing_recipient_reasons(byte channel, string? recipient, string reason) =>
        Assert.Equal(reason, MessageCentreRules.RecipientSkipReason(channel, recipient, "NZ"));

    [Fact]
    public void Recipient_is_chosen_per_channel()
    {
        Assert.Equal("jane@x.nz", MessageCentreRules.ChooseRecipient(Email, "021 555 123", "jane@x.nz", "NZ"));
        Assert.Equal("021 555 123", MessageCentreRules.ChooseRecipient(Sms, "021 555 123", "jane@x.nz", "NZ"));
        Assert.Equal("+6421555123", MessageCentreRules.ChooseRecipient(Call, "021 555 123", "jane@x.nz", "NZ"));
    }

    [Fact]
    public void Confirmed_jobs_are_skipped_only_when_asked()
    {
        Assert.True(MessageCentreRules.SkipAsConfirmed(true, "Confirmed"));
        Assert.False(MessageCentreRules.SkipAsConfirmed(false, "Confirmed"));
        Assert.False(MessageCentreRules.SkipAsConfirmed(true, "Replied"));
    }

    [Fact]
    public void Call_ref_is_stable_and_short()
    {
        var r = MessageCentreRules.BuildCallRef(new DateTime(2026, 12, 2), 123456, 789, 1);
        Assert.Equal("mc-20261202-123456-789-1", r);
        Assert.Equal(r, MessageCentreRules.BuildCallRef(new DateTime(2026, 12, 2, 9, 0, 0), 123456, 789, 1));
        Assert.True(MessageCentreRules.BuildCallRef(DateTime.Today, int.MaxValue, int.MaxValue, int.MaxValue).Length <= MessageCentreRules.MaxCallRefLength);
    }

    [Fact]
    public void A_timed_out_booking_keeps_its_attempt_so_a_retry_re_uses_the_ref()
    {
        Assert.Equal(0, MessageCentreRules.CallAttempt(Array.Empty<string?>()));
        Assert.Equal(0, MessageCentreRules.CallAttempt(new string?[] { MessageCentreRules.AmbiguousCallReason }));
        Assert.Equal(1, MessageCentreRules.CallAttempt(new string?[] { null, MessageCentreRules.AmbiguousCallReason }));
        Assert.Equal(2, MessageCentreRules.CallAttempt(new string?[] { null, "DFRNT Voice refused the call (HTTP 400)." }));
    }

    [Fact]
    public void Email_html_encodes_receiver_values()
    {
        var f = new MessageCentreRules.JobFields("<script>alert(1)</script> & Co", "E1", "Smith & Sons", "1 <b>Main</b> St", "Tuesday", "");
        var html = MessageCentreRules.RenderEmailHtml("Hi [Name],\nFrom [Sender] to [Address]", f);
        Assert.DoesNotContain("<script>", html);
        Assert.Contains("&lt;script&gt;alert(1)&lt;/script&gt; &amp; Co", html);
        Assert.Contains("Smith &amp; Sons", html);
        Assert.Contains("1 &lt;b&gt;Main&lt;/b&gt; St", html);
        Assert.Contains("<br>", html);
    }

    [Fact]
    public void Subject_and_text_stay_plain()
    {
        var f = new MessageCentreRules.JobFields("A & B", "E1", null, null, null, null);
        Assert.Equal("Hi A & B", MessageCentreRules.RenderSubject("Hi [Name]", f));
    }

    [Fact]
    public void Length_checks_reject_oversize_input()
    {
        Assert.Throws<ArgumentException>(() => MessageCentreRules.CheckLengths(new string('a', 1001), null, null, null, null));
        Assert.Throws<ArgumentException>(() => MessageCentreRules.CheckLengths(null, null, new string('a', 201), null, null));
        MessageCentreRules.CheckLengths(new string('a', 1000), null, null, null, null);
    }

    [Fact]
    public void Refresh_picks_open_calls_and_unread_replies()
    {
        var now = new DateTime(2026, 12, 2, 10, 0, 0);
        var recheck = TimeSpan.FromSeconds(30);
        Assert.True(MessageCentreRules.NeedsCallRefresh(Call, "rc-1", null, "scheduled", now.AddMinutes(-1), now, recheck));
        Assert.False(MessageCentreRules.NeedsCallRefresh(Call, "rc-1", null, "scheduled", now.AddSeconds(-5), now, recheck));
        Assert.False(MessageCentreRules.NeedsCallRefresh(Call, "rc-1", null, "completed", null, now, recheck));
        Assert.False(MessageCentreRules.NeedsCallRefresh(Call, null, null, null, null, now, recheck));
        Assert.False(MessageCentreRules.NeedsCallRefresh(Call, "rc-1", now, "scheduled", null, now, recheck));
        Assert.True(MessageCentreRules.NeedsReplyRead(Sms, 1, null, null, null));
        Assert.False(MessageCentreRules.NeedsReplyRead(Sms, 1, "Confirmed", null, null));
        Assert.False(MessageCentreRules.NeedsReplyRead(Sms, 0, null, null, null));
        Assert.False(MessageCentreRules.NeedsReplyRead(Sms, 1, null, new DateTime(2026, 12, 2), null));
        Assert.True(MessageCentreRules.NeedsReplyRead(Sms, 1, "Replied", new DateTime(2026, 12, 2), null, "Text reply"));
        Assert.False(MessageCentreRules.NeedsReplyRead(Sms, 1, "Replied", new DateTime(2026, 12, 2), null, "Dispatcher"));
    }
}
