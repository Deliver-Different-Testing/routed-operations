using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using RoutedOperations.Core.Application.Services.AiAssistant;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;

namespace RoutedOperations.Tests.Services.AiAssistant;

public sealed class CspKnowledgeOptionsValidatorTests
{
    private static ValidateOptionsResult Validate(string? baseUrl, string environment) =>
        new CspKnowledgeOptionsValidator(new FakeEnv(environment)).Validate(null, new CspKnowledgeOptions { BaseUrl = baseUrl });

    [Theory]
    [InlineData("http://csp.example.com", "Production")]
    [InlineData("http://csp.example.com", "Staging")]
    [InlineData("csp.example.com", "Production")]
    [InlineData("/relative/path", "Production")]
    [InlineData("garbage", "Development")]
    [InlineData("ftp://csp.example.com", "Development")]
    public void Rejects(string baseUrl, string environment)
    {
        var result = Validate(baseUrl, environment);

        Assert.True(result.Failed);
        Assert.Contains("CspKnowledge:BaseUrl", result.FailureMessage);
    }

    [Theory]
    [InlineData("https://csp.example.com", "Production")]
    [InlineData("HTTPS://csp.example.com/", "Production")]
    [InlineData("https://csp.example.com", "Development")]
    [InlineData("http://localhost:5000", "Development")]
    [InlineData("", "Production")]
    [InlineData(null, "Production")]
    [InlineData("  ", "Production")]
    public void Accepts(string? baseUrl, string environment) =>
        Assert.True(Validate(baseUrl, environment).Succeeded);

    private sealed class FakeEnv(string name) : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = name;
        public string ApplicationName { get; set; } = "test";
        public string ContentRootPath { get; set; } = "";
        public Microsoft.Extensions.FileProviders.IFileProvider ContentRootFileProvider { get; set; } = null!;
    }
}
