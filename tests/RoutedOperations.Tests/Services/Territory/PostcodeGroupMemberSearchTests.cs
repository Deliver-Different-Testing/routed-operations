using RoutedOperations.Core.Application.Services.Territory;

namespace RoutedOperations.Tests.Services.Territory;

/// <summary>
/// ZG6: the group list can be searched by a member postcode / zip, with a
/// wildcard. The rule that turns what the operator typed into a LIKE
/// pattern is what decides which groups come back, so it is pinned here:
///
///   * Codes are compared as the operator SEES them. NZ stores the
///     postcode as an int, so Whangarei's 0110 is 110 in the column; the
///     search pads to 4 digits first or "0110" would never match. US zips
///     are already 5-character strings.
///   * No wildcard means one exact code, so "1010" does not also return
///     every group holding 10100-style neighbours.
///   * Only digits and the wildcard reach SQL. Anything else is not a
///     postcode search (the list keeps its name / depot / client search),
///     which also keeps LIKE metacharacters such as _ and [ out.
/// </summary>
public class PostcodeGroupMemberSearchTests
{
    [Theory]
    [InlineData("1010", false, "1010")]
    [InlineData("110", false, "0110")]     // the int column dropped the zero
    [InlineData(" 0110 ", false, "0110")]
    [InlineData("21*", false, "21%")]
    [InlineData("*10", false, "%10")]
    [InlineData("2%", false, "2%")]
    [InlineData("90210", true, "90210")]
    [InlineData("601", true, "00601")]     // Puerto Rico zips start 006
    [InlineData("90*", true, "90%")]
    public void A_code_becomes_a_padded_like_pattern(string needle, bool isUs, string expected) =>
        Assert.Equal(expected, TerritoryService.MemberCodePattern(needle, isUs));

    [Theory]
    [InlineData("", false)]
    [InlineData("*", false)]          // no digit: would return every group
    [InlineData("metro", false)]
    [InlineData("21_", false)]        // LIKE metacharacter
    [InlineData("2[1]", false)]
    [InlineData("10101", false)]      // NZ postcodes are 4 digits
    [InlineData("902101", true)]      // US zips are 5
    [InlineData("21 *", false)]
    public void Anything_else_is_not_a_code_search(string needle, bool isUs) =>
        Assert.Null(TerritoryService.MemberCodePattern(needle, isUs));
}
