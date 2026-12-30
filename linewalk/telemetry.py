"""OpenTelemetry. Spans go to OTEL_EXPORTER_OTLP_ENDPOINT if it is set, and nowhere otherwise."""

import os
from contextlib import contextmanager

from opentelemetry import trace


def start(app=None):
    if not os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT"):
        return
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
    from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor

    provider = TracerProvider(resource=Resource.create({"service.name": "linewalk"}))
    provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
    trace.set_tracer_provider(provider)
    if app:
        FastAPIInstrumentor.instrument_app(app)


@contextmanager
def step(name, **facts):
    with trace.get_tracer("linewalk").start_as_current_span(name, attributes=facts) as span:
        yield span
