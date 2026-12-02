using System.IO.Compression;
using System.Security;
using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Services.HistoricArchive;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Tests.Services.HistoricArchive;

// Covers the Excel branch of ParseUploadAsync (private ParseExcel): header
// trimming, string/number/blank cells, empty sheet, header-only sheet, first
// sheet only. xlsx files are built in memory (minimal OOXML zip, inline
// strings) so no binary fixtures and no DB.
public class HistoricArchiveParseExcelTests
{
    private static HistoricArchiveService NewSvc()
    {
        var factory = Substitute.For<IDbContextFactory<DynamicDespatchDbContext>>();
        var acc = Substitute.For<IHttpContextAccessor>();
        acc.HttpContext.Returns((HttpContext?)null);
        return new HistoricArchiveService(factory, acc);
    }

    // A cell is string (inline), double (number), or null (blank/omitted).
    private static string CellXml(int col, int row, object? v)
    {
        var r = $"{(char)('A' + col)}{row}";
        return v switch
        {
            null => "",
            string s => $"<c r=\"{r}\" t=\"inlineStr\"><is><t>{SecurityElement.Escape(s)}</t></is></c>",
            double d => $"<c r=\"{r}\"><v>{d.ToString(System.Globalization.CultureInfo.InvariantCulture)}</v></c>",
            _ => throw new ArgumentException("cell type"),
        };
    }

    private static byte[] BuildXlsx(params object?[][][] sheets)
    {
        using var ms = new MemoryStream();
        using (var zip = new ZipArchive(ms, ZipArchiveMode.Create, leaveOpen: true))
        {
            void Add(string name, string content)
            {
                var e = zip.CreateEntry(name);
                using var w = new StreamWriter(e.Open(), new UTF8Encoding(false));
                w.Write(content);
            }

            Add("[Content_Types].xml",
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">" +
                "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>" +
                "<Default Extension=\"xml\" ContentType=\"application/xml\"/>" +
                "<Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/>" +
                string.Concat(sheets.Select((_, i) =>
                    $"<Override PartName=\"/xl/worksheets/sheet{i + 1}.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>")) +
                "</Types>");
            Add("_rels/.rels",
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">" +
                "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>");
            Add("xl/workbook.xml",
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?><workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" " +
                "xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets>" +
                string.Concat(sheets.Select((_, i) => $"<sheet name=\"Sheet{i + 1}\" sheetId=\"{i + 1}\" r:id=\"rId{i + 1}\"/>")) +
                "</sheets></workbook>");
            Add("xl/_rels/workbook.xml.rels",
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">" +
                string.Concat(sheets.Select((_, i) =>
                    $"<Relationship Id=\"rId{i + 1}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet{i + 1}.xml\"/>")) +
                "</Relationships>");
            for (var s = 0; s < sheets.Length; s++)
            {
                var rows = sheets[s];
                var sb = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData>");
                for (var r = 0; r < rows.Length; r++)
                {
                    sb.Append($"<row r=\"{r + 1}\">");
                    for (var c = 0; c < rows[r].Length; c++) sb.Append(CellXml(c, r + 1, rows[r][c]));
                    sb.Append("</row>");
                }
                sb.Append("</sheetData></worksheet>");
                Add($"xl/worksheets/sheet{s + 1}.xml", sb.ToString());
            }
        }
        return ms.ToArray();
    }

    private static IFormFile File(byte[] bytes, string name) =>
        new FormFile(new MemoryStream(bytes), 0, bytes.Length, "file", name);

    private static object?[][] Sheet(params object?[][] rows) => rows;

    [Fact]
    public async Task Xlsx_HeadersAndRows_Materialised()
    {
        var bytes = BuildXlsx(Sheet(
            new object?[] { "JobNumber", "Amount", "Notes" },
            new object?[] { "JRK1", 22.5, "First" },
            new object?[] { "JRK2", 13.0, "Has, comma & <tag>" }));

        var r = await NewSvc().ParseUploadAsync(File(bytes, "sample.xlsx"));

        Assert.Equal(new[] { "JobNumber", "Amount", "Notes" }, r.Headers);
        Assert.Equal(2, r.Rows.Count);
        Assert.Equal("JRK1", r.Rows[0]["JobNumber"]);
        Assert.Equal("22.5", r.Rows[0]["Amount"]);
        Assert.Equal("13", r.Rows[1]["Amount"]);
        Assert.Equal("Has, comma & <tag>", r.Rows[1]["Notes"]);
    }

    [Fact]
    public async Task Xlsx_HeaderWhitespace_IsTrimmed()
    {
        var bytes = BuildXlsx(Sheet(
            new object?[] { "  JobNumber  ", "Amount " },
            new object?[] { "J1", 1.0 }));

        var r = await NewSvc().ParseUploadAsync(File(bytes, "t.xlsx"));

        Assert.Equal(new[] { "JobNumber", "Amount" }, r.Headers);
        Assert.Equal("J1", r.Rows[0]["JobNumber"]);
    }

    [Fact]
    public async Task Xlsx_BlankCell_BecomesNull()
    {
        var bytes = BuildXlsx(Sheet(
            new object?[] { "A", "B", "C" },
            new object?[] { "x", null, "z" }));

        var r = await NewSvc().ParseUploadAsync(File(bytes, "t.xlsx"));

        Assert.Single(r.Rows);
        Assert.Equal("x", r.Rows[0]["A"]);
        Assert.Null(r.Rows[0]["B"]);
        Assert.Equal("z", r.Rows[0]["C"]);
    }

    [Fact]
    public async Task Xlsx_HeaderOnly_HasHeadersAndNoRows()
    {
        var bytes = BuildXlsx(Sheet(new object?[] { "A", "B" }));

        var r = await NewSvc().ParseUploadAsync(File(bytes, "t.xlsx"));

        Assert.Equal(new[] { "A", "B" }, r.Headers);
        Assert.Empty(r.Rows);
    }

    [Fact]
    public async Task Xlsx_EmptySheet_ReturnsEmptyGrid()
    {
        var bytes = BuildXlsx(Sheet());

        var r = await NewSvc().ParseUploadAsync(File(bytes, "t.xlsx"));

        Assert.Empty(r.Headers);
        Assert.Empty(r.Rows);
        Assert.Equal("t.xlsx", r.FileName);
    }

    [Fact]
    public async Task Xlsx_OnlyFirstSheetIsRead()
    {
        var bytes = BuildXlsx(
            Sheet(new object?[] { "A" }, new object?[] { "first" }),
            Sheet(new object?[] { "Other" }, new object?[] { "second" }));

        var r = await NewSvc().ParseUploadAsync(File(bytes, "t.xlsx"));

        Assert.Equal(new[] { "A" }, r.Headers);
        Assert.Equal("first", Assert.Single(r.Rows)["A"]);
    }

    [Fact]
    public async Task Xlsx_UppercaseExtension_IsAccepted()
    {
        var bytes = BuildXlsx(Sheet(new object?[] { "A" }, new object?[] { "v" }));

        var r = await NewSvc().ParseUploadAsync(File(bytes, "REPORT.XLSX"));

        Assert.Single(r.Rows);
    }

    [Fact]
    public async Task Xlsx_CorruptBytes_Throws()
    {
        var junk = Encoding.UTF8.GetBytes("this is not a spreadsheet");

        await Assert.ThrowsAnyAsync<Exception>(() => NewSvc().ParseUploadAsync(File(junk, "bad.xlsx")));
    }
}
