// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Test-only contract wallet that can reject plain ETH and execute
///         arbitrary calls (accept a proposal, mint, withdraw a claim...).
contract RejectingReceiver {
    bool public acceptsEth;

    function setAcceptsEth(bool accepts) external {
        acceptsEth = accepts;
    }

    receive() external payable {
        if (!acceptsEth) revert("no eth");
    }

    function execute(address target, bytes calldata data) external payable returns (bytes memory) {
        (bool ok, bytes memory result) = target.call{value: msg.value}(data);
        if (!ok) {
            // Bubble the revert reason.
            assembly {
                revert(add(result, 32), mload(result))
            }
        }
        return result;
    }
}
