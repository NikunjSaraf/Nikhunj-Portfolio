"""Adapters for the two stores.

MongoDB is the SYSTEM OF RECORD; Qdrant is a DERIVED INDEX holding nothing
Mongo does not already have. That split is ADR-0005, and the property that
makes it safe is that `chunks.embedding` lives in Mongo: Qdrant can be dropped
and rebuilt with ZERO embedding calls. Losing its volume is a two-minute
rebuild, not an incident.
"""
