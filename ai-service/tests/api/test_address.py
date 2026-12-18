from app.api.address import _chat_text, _parse


def test_reads_a_full_address():
    result = _parse('{"first_name": "Ahmed", "last_name": "Abbasi", "address1": "House 12, Street 4, DHA Phase 5", "address2": "", "city": "Lahore", "province": "pb", "zip": "54000", "country_code": "pk", "phone": "+923001234567"}')
    assert result.found is True
    assert result.address.address1 == "House 12, Street 4, DHA Phase 5"
    assert (result.address.province, result.address.country_code) == ("PB", "PK")


def test_finds_json_inside_text_and_trims_values():
    result = _parse('Here it is: {"address1": "  Plot 7 Gulberg  ", "city": " Lahore "} ok')
    assert (result.found, result.address.address1, result.address.city) == (True, "Plot 7 Gulberg", "Lahore")


def test_no_street_or_no_city_is_not_found():
    assert _parse('{"city": "Lahore"}').found is False
    assert _parse('{"address1": "House 12"}').found is False


def test_bad_codes_and_odd_values_are_left_empty():
    result = _parse('{"address1": "House 12", "city": "Lahore", "country_code": "Pakistan", "province": "Punjab", "zip": 54000, "phone": null, "first_name": true}')
    assert (result.address.country_code, result.address.province, result.address.phone, result.address.first_name) == ("", "", "", "")
    assert result.address.zip == "54000"  # a number is still a postal code


def test_unclear_answers_give_nothing():
    for answer in ["", "no address", "[1, 2]", '{"address1": '] :
        result = _parse(answer)
        assert result.found is False
        assert result.address.address1 == ""


def test_values_are_cut_to_the_form_limits():
    result = _parse('{"address1": "' + "x" * 500 + '", "city": "Lahore"}')
    assert len(result.address.address1) == 200


def test_chat_text_keeps_the_newest_messages():
    text = _chat_text([f"m{i}" for i in range(15)] + ["  ", ""])
    assert text.startswith("Message 1: m5")
    assert text.endswith("Message 10: m14")
    assert _chat_text(["", "  "]) == ""
