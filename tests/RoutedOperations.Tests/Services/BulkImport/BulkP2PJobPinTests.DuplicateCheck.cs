// UC #1194 symptom 4: a file imported twice with Autogenerate Job Number on booked
// every row twice, because nothing compared the rows with the jobs already there.
// POST /duplicate-check is that comparison. These hold the rule Kevin set: same
// client, same day, same delivery address and (when given) same reference, in live
// or archived jobs, cancelled jobs ignored; the job number too when the wizard is
// not making numbers up. Addresses below are the shapes the booking SPs really
// store (see the NZ ZZT881B and US BULKUS1 rows on the local DBs).
using RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.BulkImport;

public partial class BulkP2PJobPinTests
{
    private static readonly DateTime Day = new(2026, 11, 18);

    private static TucJob NzStored(int id, string number, DateTime? date = null, int? status = 2, bool isVoid = false, int clientId = ClientId) => new()
    {
        UcjbId = id,
        UcjbNumber = number,
        UcjbClientId = clientId,
        UcjbDate = date ?? Day.AddHours(15),
        UcjbStatus = status,
        UcjbVoid = isVoid,
        UcjbToAddr = "ingram micro, 25 Falcon Crescent",
        DeliveryAddressLine1 = "ingram micro",
        DeliveryAddressLine3 = "25 ",
        DeliveryAddressLine4 = " Falcon Crescent",
        DeliveryAddressLine5 = "Hobsonville",
        DeliveryAddressLine6 = "Auckland",
        DeliveryAddressLine7 = "616",
        UcjbClientRefa = "excess zone",
        CreatedTime = Day.AddHours(15).AddMinutes(id),
    };

    private static BulkDuplicateCheckRow NzRow(int index, string? refA = "Excess  Zone", string address = "25 Falcon Crescent", string? jobNumber = "AUTOGENERATE") => new()
    {
        RowIndex = index,
        JobNumber = jobNumber,
        BookDate = "2026-11-18",
        ToCompany = "Ingram Micro",
        ToAddress = address,
        ToSuburb = " hobsonville ",
        ToPostCode = "0616",
        ClientRefA = refA,
    };

    private static async Task<BulkDuplicateCheckResponse> Check(Rig rig, bool autogenerate, params BulkDuplicateCheckRow[] rows) =>
        await rig.Svc.CheckDuplicates(ContactId, new BulkDuplicateCheckRequest { ClientId = ClientId, AutogenerateJobNumber = autogenerate, Rows = [.. rows] });

    private static async Task<Rig> RigWith(params TucJob[] jobs)
    {
        var rig = NewRig("NZ");
        rig.Seed.TucJobs.AddRange(jobs);
        rig.Seed.TucJobStatuses.Add(new TucJobStatus { UcjsId = 2, UcjsName = "Allocated", UcjsCode = "A", UcjsReplyCode = "" });
        await rig.Seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        return rig;
    }

    [Fact]
    public async Task Duplicate_check_flags_a_row_whose_address_and_reference_match_a_job_booked_that_day()
    {
        var rig = await RigWith(NzStored(1, "ZZT881B"), NzStored(2, "ZZT881D"));

        var resp = await Check(rig, autogenerate: true, NzRow(0), NzRow(1, address: "27 Falcon Crescent"));

        Assert.True(resp.Success);
        var row = Assert.Single(resp.Rows);
        Assert.Equal(0, row.RowIndex);
        Assert.Equal(["ZZT881B", "ZZT881D"], row.Matches.Select(m => m.JobNumber));
        Assert.All(row.Matches, m => Assert.Equal("Allocated", m.Status));
        Assert.Equal(Day.AddHours(15).AddMinutes(1), row.Matches[0].BookedTime);
    }

    [Fact]
    public async Task Duplicate_check_matches_company_prefixed_street_and_a_us_zip_that_lost_its_zero()
    {
        var job = NzStored(1, "BULKUS1");
        job.UcjbToAddr = "To Co, 31 Columbia";
        job.DeliveryAddressLine3 = null;
        job.DeliveryAddressLine4 = null;
        job.DeliveryAddressLine5 = "Aliso Viejo";
        job.DeliveryAddressLine6 = "CA";
        job.DeliveryAddressLine7 = "2210";
        job.UcjbClientRefa = "M5A";
        var rig = await RigWith(job);

        var resp = await Check(rig, autogenerate: true, new BulkDuplicateCheckRow
        {
            RowIndex = 3, BookDate = "2026-11-18", ToCompany = "TO CO", ToAddress = "31 Columbia.", ToCity = "aliso viejo", ToZipCode = "02210", ClientRefA = "m5a",
        });

        Assert.Equal(3, Assert.Single(resp.Rows).RowIndex);
    }

    [Fact]
    public async Task Duplicate_check_ignores_cancelled_jobs_other_days_other_clients_and_a_different_reference()
    {
        var rig = await RigWith(
            NzStored(1, "VOIDED", status: 1000),
            NzStored(2, "VOIDFLAG", isVoid: true),
            NzStored(3, "NEXTDAY", date: Day.AddDays(1)),
            NzStored(4, "DAYBEFORE", date: Day.AddMinutes(-1)),
            NzStored(5, "OTHERCLIENT", clientId: ClientId + 1));

        var resp = await Check(rig, autogenerate: true, NzRow(0));
        Assert.Empty(resp.Rows);

        var live = await RigWith(NzStored(1, "ZZT881B"));
        Assert.Empty((await Check(live, autogenerate: true, NzRow(0, refA: "other ref"))).Rows);
        Assert.Single((await Check(live, autogenerate: true, NzRow(0, refA: null))).Rows);
    }

    [Fact]
    public async Task Duplicate_check_looks_in_the_archive_too()
    {
        var rig = NewRig("NZ");
        var stored = NzStored(1, "OLD1");
        rig.Seed.TucJobArchives.Add(new TucJobArchive
        {
            UcjbId = 1, UcjbNumber = "OLD1", UcjbClientId = ClientId, UcjbDate = stored.UcjbDate, UcjbStatus = 4,
            UcjbToAddr = stored.UcjbToAddr, DeliveryAddressLine1 = stored.DeliveryAddressLine1, DeliveryAddressLine3 = stored.DeliveryAddressLine3,
            DeliveryAddressLine4 = stored.DeliveryAddressLine4, DeliveryAddressLine5 = stored.DeliveryAddressLine5,
            DeliveryAddressLine6 = stored.DeliveryAddressLine6, DeliveryAddressLine7 = stored.DeliveryAddressLine7, UcjbClientRefa = stored.UcjbClientRefa,
        });
        await rig.Seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var match = Assert.Single(Assert.Single((await Check(rig, autogenerate: true, NzRow(0))).Rows).Matches);

        Assert.Equal("OLD1", match.JobNumber);
        Assert.True(match.Archived);
    }

    [Fact]
    public async Task Duplicate_check_compares_job_numbers_only_when_autogenerate_is_off()
    {
        var rig = await RigWith(NzStored(1, "ZZT881B"));
        var sameNumberElsewhere = NzRow(0, address: "1 Other Road", jobNumber: " zzt881b ");

        Assert.Empty((await Check(rig, autogenerate: true, sameNumberElsewhere)).Rows);
        Assert.Equal("ZZT881B", Assert.Single(Assert.Single((await Check(rig, autogenerate: false, sameNumberElsewhere)).Rows).Matches).JobNumber);
    }

    [Fact]
    public async Task Duplicate_check_reads_nothing_for_a_client_outside_the_callers_scope()
    {
        var rig = await RigWith(NzStored(1, "ZZT881B", clientId: 99));

        var resp = await rig.Svc.CheckDuplicates(ContactId, new BulkDuplicateCheckRequest { ClientId = 99, AutogenerateJobNumber = true, Rows = [NzRow(0)] });

        Assert.False(resp.Success);
        Assert.Empty(resp.Rows);
    }
}
