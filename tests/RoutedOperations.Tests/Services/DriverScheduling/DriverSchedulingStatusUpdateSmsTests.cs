using static RoutedOperations.Tests.Services.DriverScheduling.StatusUpdateHarness;

namespace RoutedOperations.Tests.Services.DriverScheduling;

/// <summary>ScheduleResponseStatusUpdateAsync: status transitions and the
/// cancellation SMS decision ladder.</summary>
public class DriverSchedulingStatusUpdateSmsTests
{
    [Fact]
    public async Task Unavailable_future_active_courier_with_mobile_clears_slot_and_sends_sms()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new[] { Cour(1, mobile: "0229999999") },
            new[] { Sched(1, Future, 8, 17) }, new[] { Resp(10, 1, 1, 1, slot: 7) });

        await UpdateAsync(NewSvc(opts), 3, 10);

        var (rs, sms) = await ReadAsync(opts);
        var r = rs.Single();
        Assert.Equal(3, r.StatusId);
        Assert.Null(r.TimeSlotId);
        Assert.NotNull(r.Updated);
        var m = sms.Single();
        Assert.Equal("SMS to Courier: C1", m.Subject);
        Assert.Contains("(Morning) has been cancelled.", m.UcmmMessage);
        Assert.EndsWith("  https://hub.test/", m.UcmmMessage);
        Assert.False(string.IsNullOrWhiteSpace(m.SendToMobile));
    }

    [Fact]
    public async Task Sms_has_no_hub_tail_when_hub_url_is_blank()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new[] { Cour(1, mobile: "0229999999") },
            new[] { Sched(1, Future, 8, 17) }, new[] { Resp(10, 1, 1, 1) });

        await UpdateAsync(NewSvc(opts, hubUrl: null), 3, 10);

        Assert.EndsWith("has been cancelled.", (await ReadAsync(opts)).Sms.Single().UcmmMessage);
    }

    [Fact]
    public async Task Sms_prefers_personal_mobile_over_courier_mobile()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new[] { Cour(1, personal: "0211111111", mobile: "0222222222") },
            new[] { Sched(1, Future, 8, 17) }, new[] { Resp(10, 1, 1, 1) });
        await UpdateAsync(NewSvc(opts), 3, 10);
        var personal = (await ReadAsync(opts)).Sms.Single().SendToMobile;

        var opts2 = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts2, new[] { Cour(1, mobile: "0211111111") },
            new[] { Sched(1, Future, 8, 17) }, new[] { Resp(10, 1, 1, 1) });
        await UpdateAsync(NewSvc(opts2), 3, 10);
        var fallback = (await ReadAsync(opts2)).Sms.Single().SendToMobile;

        Assert.Equal(fallback, personal);   // same digits -> personal won over the other number
    }

    [Fact]
    public async Task Unavailable_on_a_past_schedule_changes_status_but_sends_no_sms()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new[] { Cour(1, mobile: "0229999999") },
            new[] { Sched(1, Past, 8, 17) }, new[] { Resp(10, 1, 1, 1, slot: 7) });

        await UpdateAsync(NewSvc(opts), 3, 10);

        var (rs, sms) = await ReadAsync(opts);
        Assert.Equal(3, rs.Single().StatusId);
        Assert.Null(rs.Single().TimeSlotId);
        Assert.Empty(sms);
    }

    [Fact]
    public async Task Unavailable_for_inactive_courier_sends_no_sms()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new[] { Cour(1, active: false, mobile: "0229999999") },
            new[] { Sched(1, Future, 8, 17) }, new[] { Resp(10, 1, 1, 1) });

        await UpdateAsync(NewSvc(opts), 3, 10);

        var (rs, sms) = await ReadAsync(opts);
        Assert.Equal(3, rs.Single().StatusId);
        Assert.Empty(sms);
    }

    [Theory]
    [InlineData(null, null)]
    [InlineData("", "  ")]
    public async Task Unavailable_for_courier_without_any_mobile_sends_no_sms(string? personal, string? mobile)
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new[] { Cour(1, personal: personal, mobile: mobile) },
            new[] { Sched(1, Future, 8, 17) }, new[] { Resp(10, 1, 1, 1) });

        await UpdateAsync(NewSvc(opts), 3, 10);

        var (rs, sms) = await ReadAsync(opts);
        Assert.Equal(3, rs.Single().StatusId);
        Assert.Empty(sms);
    }

    [Fact]
    public async Task Available_flip_sets_status_and_never_sends_sms()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new[] { Cour(1, mobile: "0229999999") },
            new[] { Sched(1, Future, 8, 17) }, new[] { Resp(10, 1, 1, 3) });

        await UpdateAsync(NewSvc(opts), 1, 10);

        var (rs, sms) = await ReadAsync(opts);
        Assert.Equal(1, rs.Single().StatusId);
        Assert.Empty(sms);
    }

    [Fact]
    public async Task Row_already_at_target_status_is_left_untouched()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new[] { Cour(1, mobile: "0229999999") },
            new[] { Sched(1, Future, 8, 17) }, new[] { Resp(10, 1, 1, 3, slot: 7) });

        await UpdateAsync(NewSvc(opts), 3, 10);

        var (rs, sms) = await ReadAsync(opts);
        Assert.Equal(7, rs.Single().TimeSlotId);
        Assert.Empty(sms);
    }

    [Fact]
    public async Task Bulk_unavailable_sends_one_sms_per_changed_row()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new[] { Cour(1, mobile: "0229999999"), Cour(2, mobile: "0228888888") },
            new[] { Sched(1, Future, 8, 17) },
            new[] { Resp(10, 1, 1, 1), Resp(11, 1, 2, 3) });

        await UpdateAsync(NewSvc(opts), 3, 10, 11);

        var (rs, sms) = await ReadAsync(opts);
        Assert.All(rs, r => Assert.Equal(3, r.StatusId));
        Assert.Equal("SMS to Courier: C1", sms.Single().Subject);   // row 11 was already Unavailable
    }
}
