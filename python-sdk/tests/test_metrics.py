from __future__ import annotations

from collections.abc import Callable, Mapping

import httpx
import pytest

from devbox import (
    AuthenticationError,
    NotFoundError,
    RequestTimeoutError,
    ServiceUnavailableError,
)
from devbox.api.client._transport import AsyncTransport, SyncTransport
from devbox.models import SandboxConnection, SandboxInfo, SandboxMetricsPoint, SandboxState
from devbox.sandbox_async.main import AsyncSandbox
from devbox.sandbox_sync.main import Sandbox

METRICS = [
    {
        "timestamp": "2026-12-10T00:00:00Z",
        "timestampUnix": 1_765_324_800,
        "cpuCount": 2,
        "cpuUsedPct": 8.25,
        "memTotal": 1_024,
        "memUsed": 512,
        "memCache": 128,
        "diskTotal": 2_048,
        "diskUsed": 1_024,
        "cpuPossible": 16,
        "cpuTarget": 8,
        "cpuTargetAttempts": 3,
        "cpuWritePendingMs": 1_500,
        "envdVersion": "1.2.3",
    }
]


def test_get_metrics_reads_points_and_forwards_bounds() -> None:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json=METRICS)

    with _sandbox(handler) as sandbox:
        points = sandbox.get_metrics()

    assert len(points) == 1
    point = points[0]
    assert isinstance(point, SandboxMetricsPoint)
    assert point.timestamp_unix == 1_765_324_800
    assert point.cpu_used_pct == 8.25
    assert point.envd_version == "1.2.3"
    assert requests[0].url.path == "/sandboxes/sbx-1/metrics"
    assert "start" not in requests[0].url.params
    assert "end" not in requests[0].url.params


def test_get_metrics_forwards_unix_second_bounds_in_one_request() -> None:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json=METRICS)

    with _sandbox(handler) as sandbox:
        sandbox.get_metrics(start=1_765_324_000, end=1_765_325_000)

    assert len(requests) == 1
    assert requests[0].url.params["start"] == "1765324000"
    assert requests[0].url.params["end"] == "1765325000"


@pytest.mark.parametrize(
    ("status", "error_type"),
    [
        (503, ServiceUnavailableError),
        (401, AuthenticationError),
        (404, NotFoundError),
    ],
)
def test_get_metrics_maps_error_types(status: int, error_type: type[Exception]) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={"message": "manager error"})

    with _sandbox(handler) as sandbox, pytest.raises(error_type):
        sandbox.get_metrics()


@pytest.mark.parametrize(
    ("start", "end"),
    [(-1, None), (None, -5), (20, 10)],
)
def test_get_metrics_rejects_invalid_bounds_before_request(
    start: int | None, end: int | None
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("request should not be sent")

    with _sandbox(handler) as sandbox, pytest.raises(ValueError):
        sandbox.get_metrics(start=start, end=end)


def test_probe_classifies_deleted_sandbox_and_keeps_error_type() -> None:
    paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        paths.append(request.url.path)
        if request.url.path == "/envs":
            return httpx.Response(404, json={"message": "not found"})
        assert request.url.path == "/health"
        return httpx.Response(404)

    with _sandbox(_control_ok) as sandbox:
        try:
            sandbox._gateway = _gateway(handler)
            with pytest.raises(NotFoundError) as raised:
                sandbox.envd.get_envs()
        finally:
            sandbox._close_gateway()

    assert "沙箱已删除或已停止，重试无用" in raised.value.message  # noqa: RUF001
    assert raised.value.status_code == 404
    assert paths == ["/envs", "/health"]


def test_probe_classifies_alive_sandbox() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/envs":
            return httpx.Response(503, json={"message": "unavailable"})
        assert request.url.path == "/health"
        return httpx.Response(204, headers={"X-Envd-Version": "1.2.3"})

    with _sandbox(_control_ok) as sandbox:
        try:
            sandbox._gateway = _gateway(handler)
            with pytest.raises(ServiceUnavailableError) as raised:
                sandbox.envd.get_envs()
        finally:
            sandbox._close_gateway()

    assert "沙箱存活，瞬时问题（端口或代理）" in raised.value.message  # noqa: RUF001
    assert raised.value.status_code == 503


def test_probe_timeout_is_unreachable_and_swallowed() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/envs":
            raise httpx.ReadTimeout("data plane timed out", request=request)
        assert request.url.path == "/health"
        raise httpx.ConnectTimeout("probe timed out", request=request)

    with _sandbox(_control_ok) as sandbox:
        try:
            sandbox._gateway = _gateway(handler)
            with pytest.raises(RequestTimeoutError) as raised:
                sandbox.envd.get_envs()
        finally:
            sandbox._close_gateway()

    assert "沙箱不可达，网络问题或 envd 未就绪" in raised.value.message  # noqa: RUF001
    assert raised.value.status_code is None


def test_control_plane_failure_does_not_probe() -> None:
    paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        paths.append(request.url.path)
        return httpx.Response(503, json={"message": "no metrics backend"})

    with _sandbox(handler) as sandbox, pytest.raises(ServiceUnavailableError) as raised:
        sandbox.get_metrics()

    assert "沙箱已删除" not in raised.value.message
    assert "沙箱不可达" not in raised.value.message
    assert paths == ["/sandboxes/sbx-1/metrics"]


@pytest.mark.asyncio
async def test_async_get_metrics_and_probe() -> None:
    requests: list[httpx.Request] = []

    def control_handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json=METRICS)

    def gateway_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/envs":
            return httpx.Response(404, json={"message": "not found"})
        assert request.url.path == "/health"
        return httpx.Response(404)

    control = _async_transport(control_handler)
    sandbox = _async_sandbox(control)
    try:
        points = await sandbox.get_metrics(start=1_765_324_000)
        assert len(points) == 1
        assert requests[0].url.params["start"] == "1765324000"

        sandbox._gateway = AsyncTransport(
            "https://runtime.test",
            headers=_gateway_headers(),
            timeout=30,
            transport=httpx.MockTransport(gateway_handler),
            probe_data_plane=True,
        )
        with pytest.raises(NotFoundError) as raised:
            await sandbox.envd.get_envs()
        assert "沙箱已删除或已停止，重试无用" in raised.value.message  # noqa: RUF001
    finally:
        await sandbox.close()
        await control.close()


def _sandbox(handler: Callable[[httpx.Request], httpx.Response]) -> Sandbox:
    return Sandbox(_transport(handler), _info(), _connection(), owns_sandbox=False)


def _async_sandbox(control: AsyncTransport) -> AsyncSandbox:
    return AsyncSandbox(control, _info(), _connection(), owns_sandbox=False)


def _control_ok(request: httpx.Request) -> httpx.Response:
    raise AssertionError(f"unexpected control request: {request.url.path}")


def _transport(handler: Callable[[httpx.Request], httpx.Response]) -> SyncTransport:
    return SyncTransport(
        "https://api.test",
        headers={"X-API-Key": "secret"},
        timeout=30,
        transport=httpx.MockTransport(handler),
    )


def _async_transport(handler: Callable[[httpx.Request], httpx.Response]) -> AsyncTransport:
    return AsyncTransport(
        "https://api.test",
        headers={"X-API-Key": "secret"},
        timeout=30,
        transport=httpx.MockTransport(handler),
    )


def _gateway(handler: Callable[[httpx.Request], httpx.Response]) -> SyncTransport:
    return SyncTransport(
        "https://runtime.test",
        headers=_gateway_headers(),
        timeout=30,
        transport=httpx.MockTransport(handler),
        probe_data_plane=True,
    )


def _gateway_headers() -> Mapping[str, str]:
    return {
        "Cookie": "relay_token=connect-token",
        "E2B-Sandbox-Id": "sbx-1",
        "E2B-Sandbox-Port": "49983",
    }


def _info() -> SandboxInfo:
    return SandboxInfo(sandbox_id="sbx-1", template_id="base", state=SandboxState.RUNNING)


def _connection() -> SandboxConnection:
    return SandboxConnection(
        sandbox_id="sbx-1",
        domain="https://runtime.test",
        connect_token="connect-token",
    )
