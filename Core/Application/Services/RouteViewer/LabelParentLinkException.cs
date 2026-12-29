// Thrown by RouteViewerLabelService when a single or LHP job label would
// print another job's label because the job's ParentID points at a void
// job (UC #1257). The label package's Mode 7 joins ISNULL(ParentID, JobID)
// and only void-checks the printed job, so the bad link is caught here
// before the package is called. RunViewerLabelController maps this to
// HTTP 409.
//
// Derives from Exception, not InvalidOperationException: the controller
// maps InvalidOperationException to 501.

namespace RoutedOperations.Core.Application.Services.RouteViewer;

public class LabelParentLinkException : Exception
{
    public const string DefaultMessage = "This job's parent link looks wrong. No label printed.";

    public LabelParentLinkException() : base(DefaultMessage) { }

    public LabelParentLinkException(string message) : base(message) { }

    public LabelParentLinkException(string message, Exception innerException) : base(message, innerException) { }
}
