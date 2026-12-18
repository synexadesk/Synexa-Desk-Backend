from app.vector.local_store import LocalVectorStore, MAX_CHUNK_CHARS, search_knowledge


def test_store_namespaces_are_strictly_isolated(tmp_path):
    store = LocalVectorStore(data_dir=tmp_path)
    store.index_document("store-a", "faq-a", "Store A standard shipping takes 2 days.", title="Shipping A")
    store.index_document("store-b", "faq-b", "Store B standard shipping takes 10 days.", title="Shipping B")

    results_a = search_knowledge("store-a", "shipping days", store=store)
    results_b = search_knowledge("store-b", "shipping days", store=store)

    assert [r.source_id for r in results_a] == ["faq-a"]
    assert "2 days" in results_a[0].text
    assert [r.source_id for r in results_b] == ["faq-b"]
    assert "10 days" in results_b[0].text


def test_knowledge_survives_store_reload_from_disk(tmp_path):
    first_instance = LocalVectorStore(data_dir=tmp_path)
    first_instance.index_document("store-1", "doc-1", "Returns are accepted within 14 days.", title="Returns")

    reloaded_instance = LocalVectorStore(data_dir=tmp_path)
    results = search_knowledge("store-1", "returns days", store=reloaded_instance)

    assert len(results) == 1
    assert results[0].source_id == "doc-1"
    assert (tmp_path / "store-1.json").exists()


def test_returned_chunks_are_capped_and_deletable(tmp_path):
    store = LocalVectorStore(data_dir=tmp_path)
    long_text = "shipping " * 120
    store.index_document("store-1", "long-doc", long_text, title="Long Policy")

    results = search_knowledge("store-1", "shipping", store=store)
    assert len(results) == 1
    assert len(results[0].text) <= MAX_CHUNK_CHARS

    removed = store.delete_document("store-1", "long-doc")
    assert removed >= 1
    assert search_knowledge("store-1", "shipping", store=store) == []


def test_each_assistant_only_sees_its_own_knowledge(tmp_path):
    store = LocalVectorStore(data_dir=tmp_path)
    store.index_document("store-1", "faq-a", "Returns are accepted within 7 days.", title="Returns A", metadata={"assistant_id": "bot-a"})
    store.index_document("store-1", "faq-b", "Returns are accepted within 9 days.", title="Returns B", metadata={"assistant_id": "bot-b"})

    assert [r.source_id for r in search_knowledge("store-1", "returns days", store=store, assistant_id="bot-a")] == ["faq-a"]
    assert [r.source_id for r in search_knowledge("store-1", "returns days", store=store, assistant_id="bot-b")] == ["faq-b"]
    assert search_knowledge("store-1", "returns days", store=store, assistant_id="bot-c") == []
