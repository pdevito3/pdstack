# dotnet stack pack: standards

Scope: .NET code in C#.

Globs: `**/*.cs`, `**/*.csproj`, `**/Directory.Build.props`, `**/Directory.Packages.props`

Apply these standards only to files that match the globs. Project docs win over this pack. This pack wins over principles. A standard that overrides a principle names it.

This pack holds only the rules that apply to any .NET project. The principles give the design: `principle-rich-domain-model`, `principle-functional-core`, `principle-boundary-discipline`, and `principle-type-system-discipline`. The project docs give the patterns of the project, for example its factories, ID format, exceptions, mappers, and folder layout.

## 1. Modern C#

**Rule:** Use the C# features of the language version that the repo targets. Turn on nullable reference types. Use file-scoped namespaces, records for data, primary constructors for injection, `required` members, pattern matching, switch expressions, and collection expressions. Match the style of the file when a project doc names an older form.

**Why:** The newer forms are shorter and let the compiler find more errors. Nullable reference types make a missing value a compiler warning, not a runtime `NullReferenceException`.

**Violation:** `#nullable disable` in new code. A `!` that only silences a nullable warning. A block-scoped namespace in a new file. A class with only properties and equality for data. A field-and-constructor injection block where a primary constructor fits.

## 2. Async all the way, with the CancellationToken

**Rule:** Await each async call. Pass the `CancellationToken` that is in scope to each async call.

**Why:** A block on an async call can deadlock and holds a thread from the pool. A canceled request stops its database and HTTP work only when each call gets the token.

**Violation:** `.Result`, `.Wait()`, or `.GetAwaiter().GetResult()` on a task in app code. `async void` outside an event handler. `await ...Async()` with no token argument while a token is in scope. `CancellationToken.None` in request code.

## 3. No new warnings, central package versions

**Rule:** Fix the cause of each compiler and analyzer warning. To accept one, add its code to `NoWarn` with a comment that gives the reason. When the repo has `Directory.Packages.props`, put each NuGet version there.

**Why:** A warning that nobody fixes hides the next real one. Versions in one file stay consistent across projects.

**Violation:** `#pragma warning disable` with no reason. `Version="..."` on a `PackageReference` in a repo with central package management.

## 4. Structured logs with no personal data

**Rule:** Write logs as message templates with named properties, not string interpolation. Put only IDs, operation names, and counts in log properties, span tags, and span names. Use stable span names with no IDs in them.

**Why:** A template keeps each property searchable. Telemetry goes to shared tools with wide access and long retention.

**Violation:** `logger.LogInformation($"...")`. An email, a name, or user text in a log property or a tag. A span name that contains an ID.

## 5. EF Core tests use a real database

**Rule:** If the repo uses EF Core, test queries and data rules against the real database engine, for example in a container. Generate each migration with the EF Core tools. Do not edit a model snapshot by hand.

**Why:** The EF Core in-memory provider skips SQL translation, constraints, and collations, so it passes queries that fail in production. A hand edit to a snapshot makes the next migration wrong.

**Violation:** `UseInMemoryDatabase` in a test. A unit test that mocks `DbContext` to test a query. A model change with no migration in the diff. A hand edit to a `*ModelSnapshot.cs` file.

## 6. No reflection: source generators and blocking analyzers

**Rule:** Do not use reflection in our code, in app code or in tests. Pick the replacement by the job:

- If the code needs type information at runtime, use a source generator. Examples are a `JsonSerializerContext` for JSON, a generated mapper such as Mapperly, and a generator for service registration.
- If a rule is about the shape of the code, write a Roslyn analyzer with severity `error`, so that a violation fails the build and shows in the IDE. Target the analyzer or generator project to `netstandard2.0` and set `EnforceExtendedAnalyzerRules`. Reference the analyzer project with `OutputItemType="Analyzer"` and `ReferenceOutputAssembly="false"`. Test an analyzer or a generator with `Microsoft.CodeAnalysis.Testing` and its `ReferenceAssemblies`, not with `typeof(object).Assembly.Location`.
- Ban reflection in every project with `Microsoft.CodeAnalysis.BannedApiAnalyzers`. Put the `PackageReference` with `PrivateAssets="all"` and an `AdditionalFiles` item for this `BannedSymbols.txt` in `Directory.Build.props`, with the path `$(MSBuildThisFileDirectory)BannedSymbols.txt`. Merge these keys into the `.globalconfig` at the repo root:

```text
N:System.Reflection;Use a source generator.
T:System.Activator;Use a factory or a source generator.
```

```ini
is_global = true
dotnet_banned_api_analyzer.exclude_generated_code = true
dotnet_diagnostic.RS0030.severity = error
```

The SDK `AssemblyInfo.cs` and the `JsonSerializerContext` output use `System.Reflection`, so the build fails without the `exclude_generated_code` line. The ban flags each use of a `System.Reflection` member, for example `PropertyInfo.GetValue`, `MethodBase.Invoke`, and `Assembly.GetTypes`. A green build does not prove that the code is free of reflection. Find these in review, because the ban does not flag them:

- `using System.Reflection`, and locals of a reflection type such as `PropertyInfo`.
- Lookups on `System.Type`, for example `GetProperties()`, `GetMethod`, and `MakeGenericType`.
- `Type.GetType(string)`, `Attribute.GetCustomAttribute`, `Delegate.DynamicInvoke`, expression trees built from member names, and `dynamic`.
- JSON calls without a `JsonTypeInfo<T>` or a `JsonSerializerContext`, the generic `Serialize<T>(value)` included. For ASP.NET Core JSON, register the context in `ConfigureHttpJsonOptions` or `AddJsonOptions`.

`typeof(T)`, `obj.GetType()`, `nameof`, and type patterns stay legal. Reflection that a framework does as its own work is out of scope, for example model binding, EF Core model building with `ApplyConfigurationsFromAssembly(typeof(AppDbContext).Assembly)`, and xUnit test discovery. A library call that our code makes is in scope when a source-generated option exists, for example System.Text.Json, a mapper, or assembly scanning for DI. The `NoWarn` escape of section 3 does not apply to RS0030. Only a project doc can override this ban.

**Why:** Reflection finds errors only at runtime and breaks when the trimmer removes the members that it reads. It also allocates on each call: a new array for each `GetProperties()`, and an `object[]` with boxed values for each `Invoke`. A source generator and an analyzer run in the compiler, so the build finds the error.

**Violation:** `using System.Reflection` in our code. Any call in the review list above, or `Activator.CreateInstance` and `MethodInfo.Invoke`. A reflection-based mapper such as AutoMapper. DI registration that scans assemblies, for example Scrutor `Scan`. An architecture test that reads an assembly at runtime. An analyzer with severity `warning` or lower for a rule that must hold. A `#pragma warning disable RS0030`, a `[SuppressMessage]`, a `NoWarn`, or an `.editorconfig` severity for `RS0030`. A hand-written file marked as generated.
