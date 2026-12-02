using RoutedOperations.Core.Application.Dtos.BulkImport.Common;

namespace RoutedOperations.Core.Application.Dtos.BulkImport.Clients;

public class SchedulesResponse(Guid messageId) : BaseResponse(messageId)
{
    public IEnumerable<ScheduleDto> Schedules { get; set; }
}