namespace RoutedOperations.Core.Application.Dtos.Quote;

public record QuoteJobUploadRow(
    string? Customer,
    string? FromAddress,
    string? ToAddress,
    string? FromPostCode,
    string? ToPostCode,
    string? FromSuburb,
    string? ToSuburb,
    string? FromState,
    string? ToState,
    string? ToCompany,
    string? ToContact,
    int? Items,
    string? Reference,
    decimal? WeightKg,
    TimeOnly? WindowStart,
    TimeOnly? WindowEnd,
    bool IsPickup);

public record QuoteUploadRequest(string QuoteSetCode, List<QuoteJobUploadRow> Rows);

public record QuoteUploadResult(string QuoteSetCode, int RowsUploaded);

/// <summary>Staffing estimate only. Pricing comes from /rates (QuotePriceRequest).</summary>
public record QuoteSimulateRequest(
    string QuoteSetCode,
    int MaxStopsPerRun,
    int TargetUtilisationPct);

public record QuoteSimulateResult(
    string QuoteSetCode,
    int JobCount,
    int DriversRequired,
    double AvgShiftHours);

public record QuoteSetSummary(string QuoteSetCode, int JobCount, DateTime? LastUploadedUtc);

/// <summary>Price every job in a set for one customer, service and vehicle at a given time.</summary>
public record QuotePriceRequest(
    string QuoteSetCode,
    int ClientId,
    int SpeedId,
    int? VehicleSizeId,
    DateTime RateAt,
    bool RetryFailedOnly = false);

public record QuotePriceStarted(string QuoteSetCode, int Total);

public record QuoteJobResult(
    int QuoteJobId,
    string? Customer,
    string? ToAddress,
    string? ToSuburb,
    string? ToPostCode,
    decimal? Amount,
    int? SpeedId,
    string? Error,
    bool Pending,
    string? ToContact = null);

public record QuoteResultsSummary(
    int Total,
    int Priced,
    int Failed,
    int Pending,
    decimal TotalAmount,
    decimal AverageAmount,
    int Running = 0);

public record QuoteSetResults(QuoteResultsSummary Summary, List<QuoteJobResult> Jobs);
