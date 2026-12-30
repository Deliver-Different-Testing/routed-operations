using System.ComponentModel.DataAnnotations;

namespace RoutedOperations.Core.Application.Dtos.Linehaul;

/// <summary>A priced speed column on the Linehaul tab. Amount is the run-level
/// price for that speed, i.e. the row with no schedule.</summary>
public record LinehaulSpeedCellDto(
    int? SpeedId,
    string SpeedName,
    int? RateId,
    decimal? Amount,
    decimal? AmountPercentage);

/// <summary>
/// One linehaul run as the tab lists it. The run-level cells (any speed, plus
/// one per priced speed) are directly editable; the per-schedule prices are
/// summarised here and listed in full by <see cref="LinehaulScheduleRateDto"/>
/// when the row is expanded.
/// </summary>
public record LinehaulRunRateDto(
    int RunId,
    string RunName,
    int FromDepotId,
    string FromDepotName,
    int ToDepotId,
    string ToDepotName,
    string StartTime,
    string DespatchTime,
    /// <summary>Any-speed, any-schedule price for the client being viewed.</summary>
    LinehaulSpeedCellDto AnySpeed,
    List<LinehaulSpeedCellDto> SpeedCells,
    /// <summary>How many schedule prices this run has on the schedules the
    /// opened run lists: retired ones left out, and with a client picked only
    /// the ones they could book.</summary>
    int ScheduleRateCount,
    decimal? ScheduleMinAmount,
    decimal? ScheduleMaxAmount,
    /// <summary>Who uses the run, over the schedules the opened run lists
    /// with no client picked (GetRunSchedulesAsync): the names of the clients
    /// linked to its custom schedules, distinct and sorted, the whole list.
    /// Names, not codes (George, 11 Dec 2026).</summary>
    List<string> UsedByClients,
    /// <summary>Default (all-client) schedules on the run.</summary>
    int UsedByAllClientCount,
    /// <summary>Custom schedules on the run with no client linked.</summary>
    int UsedByNoClientCount,
    /// <summary>Speeds this run's schedules are booked at (the day rows'
    /// SpeedId behind an active leg on the run). That is the speed a rate row
    /// is matched on, so these are the only speeds worth a column.</summary>
    List<LinehaulSpeedOptionDto> RunSpeeds = null);

/// <summary>One schedule's own price on a run.</summary>
public record LinehaulScheduleRateDto(
    int RateId,
    int ScheduleId,
    string ScheduleName,
    int? SpeedId,
    string SpeedName,
    int? ClientId,
    string ClientCode,
    decimal? Amount,
    decimal? AmountPercentage,
    bool Active);

/// <summary>
/// One schedule in an opened run (spec A4 / A5). With no client picked these
/// are the schedules on the run; with a client, the ones that client could
/// book. Own* is the price set for exactly this schedule and the client being
/// viewed (all-client when none). Inherited* is what is charged when Own* is
/// empty, resolved in the same order as the rating
/// (<c>LinehaulLegPricing.PickRunRate</c>), and InheritedFrom says where it
/// came from: schedule, clientRun, runSpeed, runDefault, leg, varies or none.
/// </summary>
public record LinehaulRunScheduleDto(
    int ScheduleId,
    string ScheduleName,
    List<int> BulkRunScheduleIds,
    bool IsDefault,
    bool IsActive,
    int? SpeedId,
    string SpeedName,
    int? OwnRateId,
    decimal? OwnAmount,
    decimal? OwnAmountPercentage,
    decimal? InheritedAmount,
    decimal? InheritedAmountPercentage,
    string InheritedFrom,
    /// <summary>The clients a custom schedule is linked to, sorted by name.
    /// Empty for a default (all-client) schedule.</summary>
    List<LinehaulClientRefDto> Clients);

/// <summary>A client by id and display name (tucClient.ucclName, falling
/// back to the code, then #id).</summary>
public record LinehaulClientRefDto(int ClientId, string Name);

/// <summary>The speeds offered as columns, so the "+ Speed" picker shows real
/// names rather than ids.</summary>
public record LinehaulSpeedOptionDto(int SpeedId, string Name);

/// <summary>Depot pair actually used by at least one run, for the two filters.
/// Listing every depot would offer pairs with no runs behind them.</summary>
public record LinehaulDepotOptionDto(int DepotId, string Name);

public record LinehaulBootstrapDto(
    List<LinehaulDepotOptionDto> FromDepots,
    List<LinehaulDepotOptionDto> ToDepots,
    List<LinehaulSpeedOptionDto> Speeds);

/// <summary>
/// Set one price. Identity is the (run, schedule, speed, client) tuple rather
/// than the row id, so the caller does not have to know whether a row exists.
/// Sending both Amount and AmountPercentage is refused, and sending neither
/// clears the price by deactivating the row.
/// </summary>
public class LinehaulRateUpsertRequest
{
    [Required]
    public int LinehaulRunId { get; set; }
    public int? ScheduleId { get; set; }
    public int? SpeedId { get; set; }
    public int? ClientId { get; set; }
    public decimal? Amount { get; set; }
    public decimal? AmountPercentage { get; set; }
}
