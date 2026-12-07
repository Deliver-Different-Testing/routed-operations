using RoutedOperations.Core.Application.Services.BoxLayout;

namespace RoutedOperations.Tests.Services.BoxLayout;

public class BoxLayoutServiceTests
{
    private static BoxLayoutService NewSvc() =>
        new(CockpitTestHarness.Factory(CockpitTestHarness.NewInMemoryOptions()));

    [Fact]
    public async Task Save_ReplacesTheSetForThatPersonAndPageOnly()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        var svc = new BoxLayoutService(CockpitTestHarness.Factory(opts));

        Assert.Null(await svc.SaveAsync(7, "Dashboard", [new("A", "{}", false), new("B", "{}", true)]));
        Assert.Null(await svc.SaveAsync(8, "Dashboard", [new("Other", "{}", true)]));
        Assert.Null(await svc.SaveAsync(7, "Dashboard", [new("B", "{\"x\":1}", true), new("C", "{}", false)]));

        var mine = await svc.GetAsync(7, "Dashboard");
        Assert.Equal(["B", "C"], mine.Select(l => l.Name));
        Assert.Equal("{\"x\":1}", mine[0].LayoutJson);
        Assert.Single(await svc.GetAsync(8, "Dashboard"));
        Assert.Empty(await svc.GetAsync(7, "RouteViewer"));
    }

    [Fact]
    public async Task Save_OwnsRowsByContactAndNeverTouchesStaffRows()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await using (var ctx = new RoutedOperations.Core.Domain.DynamicDespatchDbContext(opts))
        {
            // A DespatchWeb row: owned by a staff member, same page and name as the contact's layout.
            ctx.StaffDispatchLayouts.Add(new() { Id = Guid.NewGuid(), StaffId = 7, Page = "Dashboard", Name = "A", LayoutJson = "{\"staff\":1}" });
            await ctx.SaveChangesAsync(TestContext.Current.CancellationToken);
        }
        var svc = new BoxLayoutService(CockpitTestHarness.Factory(opts));

        Assert.Null(await svc.SaveAsync(7, "Dashboard", [new("A", "{}", true)]));
        Assert.Null(await svc.SaveAsync(7, "Dashboard", []));

        Assert.Empty(await svc.GetAsync(7, "Dashboard"));
        await using var check = new RoutedOperations.Core.Domain.DynamicDespatchDbContext(opts);
        var staffRow = Assert.Single(check.StaffDispatchLayouts);
        Assert.Equal(7, staffRow.StaffId);
        Assert.Null(staffRow.ContactId);
    }

    [Fact]
    public async Task Save_KeepsOnlyOneLayoutActive()
    {
        var svc = NewSvc();

        await svc.SaveAsync(7, "Dashboard", [new("A", "{}", true), new("B", "{}", true)]);

        Assert.Single((await svc.GetAsync(7, "Dashboard")).Where(l => l.IsActive));
    }

    [Fact]
    public async Task Save_EmptyListClearsThePage()
    {
        var svc = NewSvc();
        await svc.SaveAsync(7, "Dashboard", [new("A", "{}", true)]);

        Assert.Null(await svc.SaveAsync(7, "Dashboard", []));

        Assert.Empty(await svc.GetAsync(7, "Dashboard"));
    }

    [Theory]
    [InlineData(0, "Dashboard", "A", "{}")]          // no person
    [InlineData(7, "", "A", "{}")]                   // no page
    [InlineData(7, "Dashboard", "  ", "{}")]         // blank name
    [InlineData(7, "Dashboard", "A", "")]            // no payload
    public async Task Save_RefusesBadInput(int contactId, string page, string name, string json)
    {
        var svc = NewSvc();

        Assert.NotNull(await svc.SaveAsync(contactId, page, [new(name, json, false)]));
    }

    [Fact]
    public async Task Save_RefusesDuplicateNames()
    {
        var svc = NewSvc();

        Assert.NotNull(await svc.SaveAsync(7, "Dashboard", [new("A", "{}", false), new("A", "{}", false)]));
    }
}
