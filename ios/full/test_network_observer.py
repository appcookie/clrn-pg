import asyncio
import json
import os
import unittest
from unittest.mock import patch
from mitmproxy import connection, http
from network_observer import NetworkObserver


def flow(path, method='GET', body=None, authorization=None):
    request = http.HTTPFlow(connection.Client(peername=('127.0.0.1', 1), sockname=('127.0.0.1', 2)),
        connection.Server(address=('api.shafayouxi.org', 443)))
    request.request = http.Request.make(method, 'https://api.shafayouxi.org' + path,
        b'' if body is None else json.dumps(body).encode())
    if authorization:
        request.request.headers['Authorization'] = authorization
    return request


class ObserverTests(unittest.TestCase):
    @patch('network_observer.utc_now', return_value='2026-10-28T13:50:00+00:00')
    def test_建房请求只暴露状态且可确认未发出请求(self, _clock):
        observer = NetworkObserver()
        with patch.dict(os.environ, {'MITMPROXY_CONTROL_TOKEN': 'test-token'}):
            control = flow('/native/observer/room-creation', 'POST', {'after': 0})
            control.request.host = 'test-mitmproxy.invalid'
            control.request.headers['X-E2E-Control-Token'] = 'test-token'
            self.assertTrue(observer.control(control))
            self.assertEqual(control.response.json(), {'attempts': []})
            created = flow('/v3/pay_action/do', 'POST', {'secret': 'private-value'})
            observer.request(created)
            observer.control(control)
            pending = {'sequence': 1, 'completed': False, 'status': None, 'ok': None,
                       'method': 'POST', 'path': '/v3/pay_action/do',
                       'requestAtUtc': '2026-10-28T13:50:00+00:00'}
            self.assertEqual(control.response.json()['attempts'], [
                pending])
            created.response = http.Response.make(503, b'{"ok":false,"secret":"private-value"}')
            observer.response(created)
            observer.control(control)
            self.assertEqual(control.response.json()['attempts'], [
                {**pending, 'completed': True, 'status': 503, 'ok': False,
                 'completedAtUtc': '2026-10-28T13:50:00+00:00',
                 'responseSource': 'upstream', 'failureCategory': 'upstream-http', 'failureReason': None,
                 'fixtureLookupFailed': False,
                 'serverTcpEstablished': False, 'serverTlsEstablished': False, 'viaProxy': False}])
            self.assertNotIn('private-value', json.dumps(control.response.json()))
        observer.done()
        self.assertFalse(observer.room_creation_attempts)

    def test_multiple_sessions_are_retained_and_requests_hide_password(self):
        observer = NetworkObserver()
        for device in ['one', 'two']:
            request = flow('/public/v10/user/login/username/password', 'POST',
                {'username': 'tester' + device, 'password': 'private-password', 'device_id': device})
            observer.request(request)
            request.response = http.Response.make(200, json.dumps({'ok': True, 'result': {
                'user_id': 'user-' + device, 'username': 'tester' + device,
                'api_token': {'token_type': 'Bearer', 'access_token': 'token-' + device}}}).encode())
            observer.response(request)
        self.assertEqual(len(observer.sessions), 2)
        self.assertNotIn('password', observer.events[0]['requestBody'])
        self.assertEqual(observer.sessions['user-one:one']['origin'], 'https://api.shafayouxi.org')
        request = flow('/v10/wallet/user-one', 'PUT', {}, 'Bearer token-one')
        observer.request(request)
        request.response = http.Response.make(200, b'{"ok":true,"result":{"coin":100}}')
        observer.response(request)
        self.assertEqual(observer.events[-1]['session'], 'user-one:one')
        self.assertFalse(observer.events[-1]['mocked'])
        observer.done()
        self.assertFalse(observer.sessions)
        self.assertFalse(observer.events)
        self.assertFalse(observer.authorizations)

    def test_rules_are_exact_counted_and_session_scoped(self):
        observer = NetworkObserver()
        observer.authorizations['Bearer one'] = 'one'
        observer.authorizations['Bearer two'] = 'two'
        observer.rules = [{'method': 'GET', 'path': '/v10/club', 'status': 503,
                           'body': {'ok': False}, 'session': 'one', 'remaining': 1}]
        request = flow('/v10/club', authorization='Bearer two')
        observer.request(request)
        self.assertFalse(observer.override(request))
        request = flow('/v10/club', authorization='Bearer one')
        observer.request(request)
        self.assertTrue(observer.override(request))
        self.assertEqual(request.response.status_code, 503)
        self.assertFalse(observer.rules)
        self.assertFalse(observer.override(flow('/v10/club')))

    def test_control_auth_cursor_and_clear(self):
        observer = NetworkObserver()
        with patch.dict(os.environ, {'MITMPROXY_CONTROL_TOKEN': 'test-token'}):
            request = flow('/native/observer/mark')
            request.request.host = 'test-mitmproxy.invalid'
            self.assertTrue(observer.control(request))
            self.assertEqual(request.response.status_code, 403)
            request.request.headers['X-E2E-Control-Token'] = 'test-token'
            observer.control(request)
            self.assertEqual(request.response.json(), {'sequence': 0})
            request.request.path = '/native/observer/respond'
            request.request.content = b'{"method":"GET","path":"/one","status":200,"body":{},"times":0}'
            observer.control(request)
            self.assertEqual(request.response.status_code, 400)


class HeldResponseTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.observer = NetworkObserver()
        self.path = '/v10/buy_in/auditor/test-user/applications/pending'
        self.rule = {'method': 'GET', 'path': self.path, 'status': 429, 'body': {'ok': False}, 'hold': True}

    async def test_only_matching_request_waits_and_duplicates_count_before_release(self):
        observer = self.observer
        self.assertEqual(observer.command('respond', self.rule)[0], 200)
        self.assertEqual(observer.command('respond', self.rule)[0], 400)
        for request in (flow('/different'), flow(self.path, 'POST')):
            observer.request(request)
            self.assertFalse(observer.override(request))
        self.assertEqual(observer.command('held', {}), (200, {'held': None}))

        request = flow(self.path)
        observer.request(request)
        self.assertTrue(observer.override(request))
        sequence = request.metadata['ios_sequence']
        found = asyncio.create_task(observer.wait_for_override(request))
        await asyncio.sleep(0)
        self.assertFalse(found.done())
        self.assertEqual(observer.command('held', {}), (200, {'held': {'sequence': sequence, 'requestCount': 1}}))

        other = flow('/different')
        observer.request(other)
        await observer.wait_for_override(other)
        self.assertEqual(observer.command('held', {})[1]['held']['requestCount'], 1)
        duplicate = flow(self.path)
        observer.request(duplicate)
        self.assertFalse(observer.override(duplicate))
        self.assertEqual(observer.command('held', {})[1]['held']['requestCount'], 2)
        self.assertEqual(observer.command('release', {'sequence': sequence + 1})[0], 409)
        self.assertEqual(observer.command('release', {'sequence': sequence})[0], 200)
        await asyncio.wait_for(found, timeout=1)
        self.assertEqual(request.response.status_code, 429)
        self.assertEqual(observer.command('held', {}), (200, {'held': None}))

    async def test_hold_is_bounded_and_clear_rules_releases_it(self):
        observer = self.observer
        for immediate_clear in (True, False):
            self.assertEqual(observer.command('respond', self.rule)[0], 200)
            request = flow(self.path)
            observer.request(request)
            self.assertTrue(observer.override(request))
            with patch('network_observer.HOLD_TIMEOUT_SECONDS', 0.005):
                found = asyncio.create_task(observer.wait_for_override(request))
                if immediate_clear:
                    observer.command('clear-rules', {})
                await asyncio.wait_for(found, timeout=1)
            self.assertEqual(observer.command('held', {}), (200, {'held': None}))
            self.assertEqual(request.response.status_code, 429)

    def test_rejects_multiple_uses_wrong_verb_and_nonboolean_hold(self):
        for malformed in ({'times': 2}, {'method': 'POST'}, {'hold': 'true'}):
            self.assertEqual(self.observer.command('respond', {**self.rule, **malformed})[0], 400)
