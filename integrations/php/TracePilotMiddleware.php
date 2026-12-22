<?php
/**
 * TracePilot PHP / Laravel middleware (zero external dependencies).
 *
 * Status: Provided as a lightweight adapter template.
 * NOTE: Runtime verification requires PHP 8+ (not executed in the local build environment
 * because PHP was not installed when TracePilot v0.2.0 was packaged).
 *
 * Never logs request bodies, Authorization headers, or cookies.
 *
 * Laravel usage (app/Http/Middleware/TracePilotMiddleware.php):
 *   Register globally in bootstrap/app.php or app/Http/Kernel.php.
 */

class TracePilotMiddleware
{
    private string $collectorUrl;
    private string $token;

    public function __construct(
        ?string $collectorUrl = null,
        ?string $token = null
    ) {
        $this->collectorUrl = $collectorUrl
            ?: getenv('TRACEPILOT_URL')
            ?: 'http://127.0.0.1:47832/__tracepilot/event';
        $this->token = $token
            ?? (getenv('TRACEPILOT_TOKEN') ?: '');
    }

    /**
     * Laravel-compatible middleware entry point.
     * Preserves the response and status code completely unchanged.
     */
    public function handle($request, \Closure $next)
    {
        $response = $next($request);
        $status = method_exists($response, 'getStatusCode')
            ? (int) $response->getStatusCode()
            : http_response_code();

        if ($status >= 400) {
            $content = method_exists($response, 'getContent') ? (string) $response->getContent() : '';
            $method = method_exists($request, 'method')
                ? (string) $request->method()
                : ($_SERVER['REQUEST_METHOD'] ?? 'GET');
            $endpoint = method_exists($request, 'getRequestUri')
                ? (string) $request->getRequestUri()
                : ($_SERVER['REQUEST_URI'] ?? '/');

            self::sendEvent(
                $this->collectorUrl,
                $this->token,
                $method,
                $endpoint,
                $status,
                self::extractMessage($content, $status),
                substr($content, 0, 8000),
                'laravel'
            );
        }

        return $response;
    }

    /**
     * Native PHP helper to report a handled HTTP error response.
     */
    public static function reportHttpError(
        string $method,
        string $endpoint,
        int $statusCode,
        string $message,
        ?string $filePath = null,
        ?int $line = null,
        string $framework = 'php'
    ): void {
        if ($statusCode < 400) {
            return;
        }
        $url = getenv('TRACEPILOT_URL') ?: 'http://127.0.0.1:47832/__tracepilot/event';
        $token = getenv('TRACEPILOT_TOKEN') ?: '';
        self::sendEvent($url, $token, $method, $endpoint, $statusCode, $message, $message, $framework, $filePath, $line);
    }

    private static function extractMessage(string $content, int $statusCode): string
    {
        $decoded = json_decode($content, true);
        if (is_array($decoded)) {
            if (!empty($decoded['error']) && is_string($decoded['error'])) {
                return $decoded['error'];
            }
            if (!empty($decoded['message']) && is_string($decoded['message'])) {
                return $decoded['message'];
            }
        }
        $trimmed = trim($content);
        return $trimmed !== '' ? substr($trimmed, 0, 300) : "HTTP {$statusCode}";
    }

    private static function sendEvent(
        string $collectorUrl,
        string $token,
        string $method,
        string $endpoint,
        int $statusCode,
        string $message,
        string $rawError,
        string $framework,
        ?string $filePath = null,
        ?int $line = null
    ): void {
        $payload = json_encode([
            'language' => 'php',
            'framework' => $framework,
            'method' => strtoupper($method),
            'endpoint' => $endpoint ?: '/',
            'statusCode' => $statusCode,
            'message' => $message,
            'filePath' => $filePath,
            'line' => $line,
            'column' => null,
            'expectedFailure' => $statusCode >= 400 && $statusCode < 500,
            'rawError' => $rawError,
        ]);

        if ($payload === false) {
            return;
        }

        $headers = "Content-Type: application/json\r\n";
        if ($token !== '') {
            $headers .= "x-tracepilot-token: {$token}\r\n";
        }

        $context = stream_context_create([
            'http' => [
                'method' => 'POST',
                'header' => $headers,
                'content' => $payload,
                'timeout' => 1.0,
                'ignore_errors' => true,
            ],
        ]);

        // Suppress warnings if TracePilot is closed or unreachable.
        @file_get_contents($collectorUrl, false, $context);
    }
}
