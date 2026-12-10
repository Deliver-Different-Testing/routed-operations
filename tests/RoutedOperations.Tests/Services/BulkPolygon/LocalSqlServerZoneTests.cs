namespace RoutedOperations.Tests.Services.BulkPolygon;

/// <summary>
/// Collection marker that serialises the opt-in SQL Server test classes which
/// call BulkPolygonService.AddToZoneAsync against the same local database
/// (ZoneOverlapSqlServerTests, ZoneOverlapReviewSqlServerTests,
/// PolygonAppAutoTagSqlServerTests, ZoneOverlapReshapeSqlServerTests), plus BulkPolygonCreateAtomicSqlServerTests,
/// which writes polygon rows to the same tables. Run in parallel they deadlocked
/// on local NZ on 2026-12-10 (SqlException "chosen as the deadlock victim").
///
/// The AddToZone classes pick "the first zone group with no shapes" and then write
/// BulkZonePolygon rows into it inside a transaction that is rolled back. Run
/// in parallel, one class's open transaction takes locks on that group's rows
/// while the other reads or writes the same group, so they can block each
/// other or see a group that is no longer empty. Sharing one collection name
/// makes xUnit run them one after another. Any future SQL Server test that
/// places shapes in zones should join this collection.
/// </summary>
public static class LocalSqlServerZoneTests
{
    public const string CollectionName = "Local SQL Server zone placement";
}
