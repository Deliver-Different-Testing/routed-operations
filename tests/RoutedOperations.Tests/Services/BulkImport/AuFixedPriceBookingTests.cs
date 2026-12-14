using System.Reflection;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using NSubstitute.Core;
using RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;
using RoutedOperations.Core.Application.Services.BulkImport;
using RoutedOperations.Core.Application.Services.Routing;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Infrastructure;

namespace RoutedOperations.Tests.Services.BulkImport;

// AU fixed-price rows: after the proc books the job, the breakdown is rewritten so the
// invoice gets a fuel line and the driver gets pay. NZ, US and unpriced AU rows are untouched.
public partial class AuFixedPriceBookingTests
{
    private const int ClientId = 5;
    private const int Speed = 3;
    private const int ContactId = 1;
    private const int JobId = 900;
    private static readonly DateTime BookDate = new(2031, 3, 4, 9, 30, 15);

    private sealed class RecordingContext(DbContextOptions options, IDespatchContextProcedures procs)
        : DynamicDespatchDbContext(options)
    {
        public override IDespatchContextProcedures Procedures { get => procs; set { } }
    }

    private sealed class NoHttp : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new(new BulkImportServiceV2CoreTests.FakeHandler());
    }

    private sealed class Svc(
        IDbContextFactory<DynamicDespatchDbContext> factory, IHttpContextAccessor accessor, AddressService address, IBulkClientScope scope)
        : BulkImportServiceV2(factory, new NoHttp(), accessor, address, scope,
            Substitute.For<IBulkTruckPreflight>(), Substitute.For<IBulkTruckInserter>(), Substitute.For<IBulkP2PItemInserter>())
    {
        public List<ExceleratorRateRow> Rates { get; } = [];
        public List<ExceleratorRateRequest> RateCalls { get; } = [];
        public List<(int JobId, string Text)> Breakdowns { get; } = [];
        public Exception? BreakdownFails { get; set; }
        public bool KmFails { get; set; }

        protected override Task<IReadOnlyList<ExceleratorRateRow>> GetExceleratorRatesAsync(ExceleratorRateRequest r)
        {
            RateCalls.Add(r);
            return Task.FromResult<IReadOnlyList<ExceleratorRateRow>>([.. Rates]);
        }

        protected override Task<int?> GetKmAsync(string fromLatLng, string toLatLng) => Task.FromResult<int?>(KmFails ? null : 12);

        protected override Task InsertPricingBreakdownAsync(int jobId, string pricingBreakdown)
        {
            if (BreakdownFails != null)
            {
                throw BreakdownFails;
            }

            Breakdowns.Add((jobId, pricingBreakdown));
            return Task.CompletedTask;
        }
    }

    private sealed record Rig(Svc Svc, DynamicDespatchDbContext Seed, IDespatchContextProcedures Procs);

    private static Rig NewRig(string country)
    {
        var options = BulkImportTestHarness.NewOptions();
        var procs = Substitute.For<IDespatchContextProcedures>();
        var factory = Substitute.For<IDbContextFactory<DynamicDespatchDbContext>>();
        factory.CreateDbContext().Returns(_ => new RecordingContext(options, procs));
        factory.CreateDbContextAsync(Arg.Any<CancellationToken>())
            .Returns(_ => Task.FromResult<DynamicDespatchDbContext>(new RecordingContext(options, procs)));

        var accessor = BulkImportTestHarness.Accessor(country, "4", "UTC");
        var scope = new BulkClientScope(accessor);
        var here = new HereGeocodeService(
            new HttpClient(new BulkImportServiceV2CoreTests.FakeHandler()),
            new AppSettings { HereMapsApiKey = string.Empty });
        var address = new AddressService(factory, accessor, here, BulkImportTestHarness.Cache(accessor), scope);
        var svc = new Svc(factory, accessor, address, scope);

        var seed = BulkImportTestHarness.Context(options);
        seed.TucClients.Add(new TucClient { UcclId = ClientId, UcclCode = "ACME", UcclName = "Acme", UcclActive = true, JobPrefix = "AC" });
        seed.TucJobTypes.Add(new TucJobType { UcjtId = Speed, UcjtName = "Standard", SystemName = "ST", ZoneRated = false });
        seed.TucClientContacts.Add(new TucClientContact { UcctId = ContactId, UcctFirstname = "Pat", UcctSurname = "Test", UcctEmail = "pat@example.invalid", StaffId = 77 });
        seed.TucNoteTypes.Add(new TucNoteType { NoteTypeId = 1, NoteTypeName = "Delivery Notes", Description = "", IsActive = true });
        seed.TucJobs.Add(new TucJob { UcjbId = JobId, UcjbNumber = "S1" });
        seed.VehicleSizes.AddRange(
            new RoutedOperations.Core.Domain.Despatch.VehicleSize { VehicleSizeId = 2, VehicleName = "Flat Top" },
            new RoutedOperations.Core.Domain.Despatch.VehicleSize { VehicleSizeId = 28, VehicleName = "Car" });
        seed.SaveChanges();

        var usProc = typeof(IDespatchContextProcedures).GetMethod(nameof(IDespatchContextProcedures.DD_stpJob_InsertExceleratorAsync))!;
        var usNames = usProc.GetParameters();
        procs.WhenForAnyArgs(p => usProc.Invoke(p, new object?[usNames.Length]))
            .Do(call =>
            {
                for (var i = 0; i < usNames.Length; i++)
                {
                    if (usNames[i].Name == "jobID")
                    {
                        Set(call.Args()[i], JobId);
                    }
                }
            });
        return new Rig(svc, seed, procs);
    }

    private static void Set(object? output, object? value) =>
        output!.GetType().GetMethod("SetValue", BindingFlags.Instance | BindingFlags.NonPublic)!.Invoke(output, [value]);

    private static List<Dictionary<string, object?>> ProcCalls(Rig rig) =>
        [.. rig.Procs.ReceivedCalls()
            .Where(c => c.GetMethodInfo().Name == "DD_stpJob_InsertExceleratorAsync")
            .Select(ToArguments)];

    private static Dictionary<string, object?> ToArguments(ICall call)
    {
        var names = call.GetMethodInfo().GetParameters().Select(p => p.Name!).ToArray();
        return names.Zip(call.GetArguments()).ToDictionary(p => p.First, p => p.Second);
    }

    private static ExceleratorRateRow DriverRate(decimal pay, decimal fuel) =>
        new() { JobTypeID = Speed, Rate = 999m, DriverPay = pay, DriverFuel = fuel };

    private static StaffImportRequest StaffRequest(params (string Key, object Value)[] cells)
    {
        var row = new Dictionary<string, object>
        {
            { "ClientID", ClientId }, { "JobNumber", "S1" }, { "Speed", Speed }, { "Qty", 2 }, { "Weight", 12.5 },
            { "Length", 50 }, { "Width", 40 }, { "Height", 30 }, { "Vehicle", "Car" },
            { "FromAddress", "1 From St" }, { "ToAddress", "2 To St" }, { "FromState", "NSW" }, { "ToState", "VIC" },
            { "FromPostCode", 2000 }, { "ToPostCode", 3000 },
            { "PickUpLatitude", "-33.8688" }, { "PickUpLongitude", "151.2093" },
            { "DeliveryLatitude", "-37.8136" }, { "DeliveryLongitude", "144.9631" }
        };
        foreach (var (key, value) in cells)
        {
            row[key] = value;
        }

        return new StaffImportRequest { Jobs = [row] };
    }

    private static BulkImportRequest WizardRequest(Action<BulkImportJobCreateDto>? tweak = null)
    {
        var job = new BulkImportJobCreateDto
        {
            JobNumber = "W1", FromContact = "Sender", FromCompany = "From Co", FromAddress = "1 From St",
            FromCity = "Sydney", FromState = "NSW", FromZipCode = "2000",
            ToCompany = "To Co", ToAddress = "2 To St", ToCity = "Melbourne", ToState = "VIC", ToZipCode = "3000",
            ToContact = "Receiver", ToContactPhone = "000", Quantity = 2,
            Length = 50m, Width = 40m, Height = 30m, Weight = 12.5m, Vehicle = "Car"
        };
        tweak?.Invoke(job);
        return new BulkImportRequest
        {
            ClientId = ClientId,
            SpeedId = Speed,
            BookDate = BookDate,
            JobType = "ondemand",
            Jobs = [job]
        };
    }
}
