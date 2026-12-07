// S3PhotoReader.GetLegPodMediaAsync: per folder, try the reference month, then
// the month before, then the month after, stopping at the first month with any
// object. IAmazonS3 is an NSubstitute fake keyed by listing prefix; no bucket
// is touched. Env var S3Bucket is set per test and cleared in Dispose.
using Amazon.S3;
using Amazon.S3.Model;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Services.RouteViewer;

namespace RoutedOperations.Tests.Services.RouteViewer;

[Collection("S3EnvVar")]
public class S3PhotoReaderLegPodMediaTests : IDisposable
{
    private const string BucketName = "leg-bucket";
    private const int JobId = 77;

    public S3PhotoReaderLegPodMediaTests() => Environment.SetEnvironmentVariable("S3Bucket", BucketName);

    public void Dispose()
    {
        Environment.SetEnvironmentVariable("S3Bucket", null);
        GC.SuppressFinalize(this);
    }

    // Fake bucket: prefix -> keys listed under it; key -> bytes (or a failure).
    private sealed class Bucket
    {
        public Dictionary<string, List<string>> Listing { get; } = new();
        public Dictionary<string, byte[]> Objects { get; } = new();
        public HashSet<string> Failing { get; } = new();
        public List<string> ListedPrefixes { get; } = new();
        public IAmazonS3 S3 { get; }

        public Bucket()
        {
            S3 = Substitute.For<IAmazonS3>();
            S3.ListObjectsV2Async(Arg.Any<ListObjectsV2Request>(), Arg.Any<CancellationToken>())
                .Returns(ci =>
                {
                    var req = ci.Arg<ListObjectsV2Request>();
                    ListedPrefixes.Add(req.Prefix);
                    Assert.Equal(BucketName, req.BucketName);
                    var keys = Listing.TryGetValue(req.Prefix, out var k) ? k : new List<string>();
                    return Task.FromResult(new ListObjectsV2Response
                    {
                        S3Objects = keys.Select(x => new S3Object { Key = x }).ToList()
                    });
                });
            S3.GetObjectAsync(BucketName, Arg.Any<string>(), Arg.Any<CancellationToken>())
                .Returns(ci =>
                {
                    var key = ci.ArgAt<string>(1);
                    if (Failing.Contains(key))
                    {
                        throw new AmazonS3Exception("denied");
                    }

                    return Task.FromResult(new GetObjectResponse { ResponseStream = new MemoryStream(Objects[key]) });
                });
        }

        public void Put(string prefix, string key, params byte[] data)
        {
            if (!Listing.TryGetValue(prefix, out var l))
            {
                Listing[prefix] = l = new List<string>();
            }

            l.Add(key);
            Objects[key] = data;
        }
    }

    private static S3PhotoReader NewSut(Bucket b) => new(b.S3, NullLogger<S3PhotoReader>.Instance);

    private static readonly DateTime Mid = new(2026, 11, 15);

    [Fact]
    public async Task AllThreeFolders_ReferenceMonthHit_TaggedWithKindAndStopsAtFirstMonth()
    {
        var b = new Bucket();
        b.Put($"DeliveryPhotos/2026/11/{JobId}-", "DeliveryPhotos/2026/11/77-a", 1, 2);
        b.Put($"DeliverySignatures/2026/11/{JobId}-", "DeliverySignatures/2026/11/77-b", 3);
        b.Put($"PickupPhotos/2026/11/{JobId}-", "PickupPhotos/2026/11/77-c", 4);

        var result = await NewSut(b).GetLegPodMediaAsync(JobId, Mid, Mid);

        Assert.Equal(
            new[]
            {
                ("DeliveryPhotos/2026/11/77-a", "Delivery photo"),
                ("DeliverySignatures/2026/11/77-b", "Signature"),
                ("PickupPhotos/2026/11/77-c", "Pickup photo")
            },
            result.Select(r => (r.Key, r.Kind)).ToArray());
        Assert.Equal(new byte[] { 1, 2 }, result[0].Data);
        Assert.Equal(3, b.ListedPrefixes.Count);
    }

    [Fact]
    public async Task ReferenceMonthEmpty_FallsBackToPreviousMonth_AndDoesNotLookAtNext()
    {
        var b = new Bucket();
        b.Put($"DeliveryPhotos/2026/10/{JobId}-", "DeliveryPhotos/2026/10/77-a", 9);
        b.Put($"DeliveryPhotos/2026/12/{JobId}-", "DeliveryPhotos/2026/12/77-z", 8);

        var result = await NewSut(b).GetLegPodMediaAsync(JobId, Mid, Mid);

        Assert.Equal("DeliveryPhotos/2026/10/77-a", Assert.Single(result).Key);
        Assert.DoesNotContain($"DeliveryPhotos/2026/12/{JobId}-", b.ListedPrefixes);
    }

    [Fact]
    public async Task PreviousMonthEmpty_FallsBackToNextMonth()
    {
        var b = new Bucket();
        b.Put($"DeliverySignatures/2026/12/{JobId}-", "DeliverySignatures/2026/12/77-s", 5);

        var result = await NewSut(b).GetLegPodMediaAsync(JobId, Mid, Mid);

        var only = Assert.Single(result);
        Assert.Equal("Signature", only.Kind);
        Assert.Equal(new[] { "DeliverySignatures/2026/11/77-", "DeliverySignatures/2026/10/77-", "DeliverySignatures/2026/12/77-" },
            b.ListedPrefixes.Where(p => p.StartsWith("DeliverySignatures")).ToArray());
    }

    [Fact]
    public async Task NothingAnywhere_ReturnsEmptyAfterTryingEveryMonthOfEveryFolder()
    {
        var b = new Bucket();

        var result = await NewSut(b).GetLegPodMediaAsync(JobId, Mid, Mid);

        Assert.Empty(result);
        Assert.Equal(9, b.ListedPrefixes.Count);
    }

    [Fact]
    public async Task JanuaryReference_LooksAtPreviousDecemberOfPriorYear()
    {
        var b = new Bucket();

        await NewSut(b).GetLegPodMediaAsync(JobId, new DateTime(2026, 1, 31), new DateTime(2026, 1, 31));

        Assert.Contains($"DeliveryPhotos/2025/12/{JobId}-", b.ListedPrefixes);
        Assert.Contains($"DeliveryPhotos/2026/02/{JobId}-", b.ListedPrefixes);
    }

    [Fact]
    public async Task DecemberReference_LooksAtNextJanuaryOfFollowingYear()
    {
        var b = new Bucket();

        await NewSut(b).GetLegPodMediaAsync(JobId, new DateTime(2026, 12, 1), new DateTime(2026, 12, 1));

        Assert.Contains($"PickupPhotos/2027/01/{JobId}-", b.ListedPrefixes);
    }

    [Fact]
    public async Task PickupFolderUsesPickupReference_DeliveryFoldersUseDeliveryReference()
    {
        var b = new Bucket();
        b.Put($"PickupPhotos/2026/10/{JobId}-", "PickupPhotos/2026/10/77-p", 1);
        b.Put($"DeliveryPhotos/2026/11/{JobId}-", "DeliveryPhotos/2026/11/77-d", 2);

        var result = await NewSut(b).GetLegPodMediaAsync(JobId, new DateTime(2026, 11, 20), new DateTime(2026, 10, 3));

        Assert.Equal(new[] { "Delivery photo", "Pickup photo" }, result.Select(r => r.Kind).ToArray());
    }

    [Fact]
    public async Task ObjectThatFailsToRead_IsSkipped_ButSiblingsAndLaterFoldersStillReturned()
    {
        var b = new Bucket();
        b.Put($"DeliveryPhotos/2026/11/{JobId}-", "DeliveryPhotos/2026/11/77-bad", 1);
        b.Put($"DeliveryPhotos/2026/11/{JobId}-", "DeliveryPhotos/2026/11/77-good", 2);
        b.Put($"PickupPhotos/2026/11/{JobId}-", "PickupPhotos/2026/11/77-p", 3);
        b.Failing.Add("DeliveryPhotos/2026/11/77-bad");

        var result = await NewSut(b).GetLegPodMediaAsync(JobId, Mid, Mid);

        Assert.Equal(new[] { "DeliveryPhotos/2026/11/77-good", "PickupPhotos/2026/11/77-p" },
            result.Select(r => r.Key).ToArray());
        // A month whose only hit failed to read still counts as the hit: no spill into other months.
        Assert.DoesNotContain($"DeliveryPhotos/2026/10/{JobId}-", b.ListedPrefixes);
    }

    [Fact]
    public async Task ListingReturnsNullObjects_TreatedAsEmptyAndMovesToNextMonth()
    {
        var b = new Bucket();
        var calls = 0;
        b.S3.ListObjectsV2Async(Arg.Any<ListObjectsV2Request>(), Arg.Any<CancellationToken>())
            .Returns(ci =>
            {
                calls++;
                return Task.FromResult(new ListObjectsV2Response { S3Objects = null });
            });

        var result = await NewSut(b).GetLegPodMediaAsync(JobId, Mid, Mid);

        Assert.Empty(result);
        Assert.Equal(9, calls);
    }

    [Fact]
    public async Task MissingBucketEnvVar_Throws()
    {
        Environment.SetEnvironmentVariable("S3Bucket", null);
        var b = new Bucket();

        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            NewSut(b).GetLegPodMediaAsync(JobId, Mid, Mid));
    }
}
