// UC #1194. The booking SPs (NZ INT_stpJob_BulkInsert, US DD_stpJob_InsertExcelerator)
// commit the job themselves. The delivery note and the "import as completed" update
// are separate EF saves that run afterwards. When one of those failed (the tucNote
// insert threw SQL 334), the row went into the failed list although the job was
// booked, the wizard showed it in the km-rated review, and the operator imported it
// again: a double booking. Kevin's rule (decision 2): a booked row is IMPORTED, with
// a warning naming what was not saved. These tests hold that rule on every path that
// books through an SP and then saves something with EF.

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Diagnostics;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.BulkImport;

public partial class BulkP2PJobPinTests
{
    // Refuses a save that carries a matching entry, the way SQL Server refused the
    // tucNote insert. `times` limits how often, so a later row can show the context
    // was left clean.
    private sealed class FailingSave(Func<EntityEntry, bool> match, int times = int.MaxValue) : SaveChangesInterceptor
    {
        private int _failures;

        public override InterceptionResult<int> SavingChanges(DbContextEventData eventData, InterceptionResult<int> result)
        {
            Check(eventData.Context!);
            return base.SavingChanges(eventData, result);
        }

        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            Check(eventData.Context!);
            return base.SavingChangesAsync(eventData, result, cancellationToken);
        }

        private void Check(DbContext ctx)
        {
            if (_failures < times && ctx.ChangeTracker.Entries().Any(match))
            {
                _failures++;
                throw new InvalidOperationException("simulated save failure after booking");
            }
        }
    }

    private static FailingSave NoteSaveFails(int times = int.MaxValue) =>
        new(e => e.Entity is TucNote && e.State == EntityState.Added, times);

    private static int SavedNotes(Rig rig) => rig.Seed.TucNotes.AsNoTracking().Count();

    [Fact]
    public async Task Us_wizard_row_booked_but_note_not_saved_is_imported_with_a_warning_not_failed()
    {
        var rig = NewRig("US", interceptor: NoteSaveFails());

        var resp = await rig.Svc.Import(ContactId, UsRequest());

        Assert.True(resp.Success);
        // Not in Jobs: on-demand returns only failed rows there, and the wizard
        // must not offer a booked job for import again.
        Assert.True(resp.Jobs == null || resp.Jobs.Count == 0, "booked row was reported as failed");
        var warning = Assert.Single(resp.Warnings);
        Assert.StartsWith("Job US1 booked, but the delivery note was not saved:", warning);
        // The job's items still go in: the row is treated as the booked job it is.
        Assert.Equal(900, SentJob(rig, expectedIsNz: false).JobId);
    }

    [Fact]
    public async Task Nz_wizard_row_booked_but_note_not_saved_is_imported_with_a_warning_not_failed()
    {
        var rig = NewRig("NZ", interceptor: NoteSaveFails());
        var req = NzRequest();
        req.Jobs.Single().Notes = "row note";

        var resp = await rig.Svc.Import(ContactId, req);

        Assert.True(resp.Success);
        Assert.True(resp.Jobs == null || resp.Jobs.Count == 0, "booked row was reported as failed");
        Assert.StartsWith("Job S1 booked, but the delivery note was not saved:", Assert.Single(resp.Warnings));
    }

    [Fact]
    public async Task A_failed_note_does_not_poison_the_next_rows_note()
    {
        // The first note save fails. Before the fix the failed TucNote stayed
        // tracked as Added, so every later SaveChanges retried it and failed too.
        var rig = NewRig("US", interceptor: NoteSaveFails(times: 1));
        var req = UsRequest();
        var second = UsRequest().Jobs.Single();
        second.JobNumber = "US2";
        second.Notes = "second note";
        req.Jobs = [req.Jobs!.Single(), second];

        var resp = await rig.Svc.Import(ContactId, req);

        Assert.True(resp.Jobs == null || resp.Jobs.Count == 0);
        Assert.StartsWith("Job US1 booked", Assert.Single(resp.Warnings));
        Assert.Equal("second note", rig.Seed.TucNotes.AsNoTracking().Single().NoteText);
    }

    [Fact]
    public async Task Us_wizard_row_booked_but_not_marked_completed_is_imported_with_a_warning()
    {
        var rig = NewRig("US", interceptor: new FailingSave(e => e.Entity is TucJob && e.State == EntityState.Modified));
        var req = UsRequest();
        req.ImportAsCompleted = true;

        var resp = await rig.Svc.Import(ContactId, req);

        Assert.True(resp.Jobs == null || resp.Jobs.Count == 0, "booked row was reported as failed");
        Assert.StartsWith("Job US1 booked, but it was not marked completed:", Assert.Single(resp.Warnings));
        // The note is still written after the failed completion update.
        Assert.Equal(1, SavedNotes(rig));
    }

    [Theory]
    [InlineData("NZ")]
    [InlineData("US")]
    public async Task Staff_row_booked_but_note_not_saved_counts_as_imported_with_a_warning(string country)
    {
        var rig = NewRig(country, interceptor: NoteSaveFails());

        var resp = await rig.Svc.StaffImport(ContactId, StaffRequest());

        Assert.Equal(1, resp.SuccessCount);
        Assert.Empty(resp.FailedJobs);
        Assert.StartsWith("Job S1 booked, but the delivery note was not saved:", Assert.Single(resp.Warnings));
    }

    [Fact]
    public async Task Us_staff_schedule_row_booked_but_items_not_saved_counts_as_imported_with_a_warning()
    {
        // A schedule speed (4+ digits) books through the SP first, then inserts the
        // items with NET_stpBulkJobItems_Insert. When that insert threw, the row was
        // counted in SuccessCount AND listed in FailedJobs, inviting a re-import.
        var rig = NewRig("US");
        var itemsProc = typeof(IDespatchContextProcedures).GetMethod(nameof(IDespatchContextProcedures.NET_stpBulkJobItems_InsertAsync))!;
        rig.Procs.WhenForAnyArgs(p => itemsProc.Invoke(p, new object?[itemsProc.GetParameters().Length]))
            .Do(_ => throw new InvalidOperationException("simulated item insert failure after booking"));

        var resp = await rig.Svc.StaffImport(ContactId, StaffRequestNoNotes(speed: 12003));

        Assert.Equal(1, resp.SuccessCount);
        Assert.Empty(resp.FailedJobs);
        Assert.StartsWith("Job S1 booked, but not all of its items were saved:", Assert.Single(resp.Warnings));
    }
}
